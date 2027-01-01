// Tornado 3D — Realistic 3D Spatialized Storm & Physics Collision Audio Engine
// Muted by default. Zero playback until user clicks Sound.

import { AUDIO_EVENT_STRIDE, PLAY_PAUSE } from './tornado_constants.js';

const MAT_WOOD = 0;
const MAT_METAL = 1;
const MAT_SOFT = 2;
const EVT_BREAKUP = 1;

export class TornadoAudioEngine {
  constructor() {
    this.ctx = null;
    this.enabled = false;
    this.master = null;
    this.noiseBuf = null;
    this.corePanner = null;
    this.roarFilter = null;
    this.roarGain = null;
    this.howlFilterA = null;
    this.howlFilterB = null;
    this.howlGain = null;
    this.localShearFilter = null;
    this.localShearGain = null;
    this.rainGain = null;
    this.activeVoices = 0;
    this.maxVoices = 10;
    this.lastBurstT = 0;
    this.burstCount = 0;
  }

  _makeNoiseBuffer(ctx, secs = 3.0) {
    const len = Math.floor(ctx.sampleRate * secs);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const out = buf.getChannelData(0);
    // Paul Kellet pink-ish storm noise (richer low-mid energy than white, less muddy than brown)
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      out[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.14));
      b6 = w * 0.115926;
    }
    return buf;
  }

  _makePanner(x, y, z, refDist = 18, maxDist = 420) {
    const ctx = this.ctx;
    const p = ctx.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = refDist;
    p.maxDistance = maxDist;
    p.rolloffFactor = 1.1;
    p.coneInnerAngle = 360;
    if (p.positionX) {
      p.positionX.value = x;
      p.positionY.value = y;
      p.positionZ.value = z;
    } else if (p.setPosition) {
      p.setPosition(x, y, z);
    }
    return p;
  }

  _ensure() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const noiseBuf = this._makeNoiseBuffer(ctx, 3.0);

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.knee.value = 18;
    comp.ratio.value = 5;
    comp.attack.value = 0.008;
    comp.release.value = 0.18;

    const master = ctx.createGain();
    master.gain.value = 0.0;
    master.connect(comp).connect(ctx.destination);

    // 1. 3D-positioned Tornado Core (HRTF panner at coreX, 18, coreZ)
    const corePanner = ctx.createPanner();
    corePanner.panningModel = 'HRTF';
    corePanner.distanceModel = 'inverse';
    corePanner.refDistance = 32;
    corePanner.maxDistance = 520;
    corePanner.rolloffFactor = 0.85;
    corePanner.connect(master);

    // Layer A: "Freight train" low-end turbulent roar with chaotic pressure LFO
    const roarSrc = ctx.createBufferSource();
    roarSrc.buffer = noiseBuf;
    roarSrc.loop = true;
    const roarFilter = ctx.createBiquadFilter();
    roarFilter.type = 'lowpass';
    roarFilter.frequency.value = 115;
    roarFilter.Q.value = 1.2;
    const roarGain = ctx.createGain();
    roarGain.gain.value = 0.85;
    const lfoA = ctx.createOscillator();
    lfoA.frequency.value = 0.72;
    const lfoAGain = ctx.createGain();
    lfoAGain.gain.value = 32;
    lfoA.connect(lfoAGain).connect(roarFilter.frequency);
    lfoA.start();
    roarSrc.connect(roarFilter).connect(roarGain).connect(corePanner);
    roarSrc.start();

    // Layer B: Dual sweeping cyclonic mid-band howls (eerie vortex whistle)
    const howlSrc = ctx.createBufferSource();
    howlSrc.buffer = noiseBuf;
    howlSrc.loop = true;
    const howlFilterA = ctx.createBiquadFilter();
    howlFilterA.type = 'bandpass';
    howlFilterA.frequency.value = 320;
    howlFilterA.Q.value = 4.6;
    const howlFilterB = ctx.createBiquadFilter();
    howlFilterB.type = 'bandpass';
    howlFilterB.frequency.value = 690;
    howlFilterB.Q.value = 5.4;
    const howlGain = ctx.createGain();
    howlGain.gain.value = 0.34;
    const lfoB = ctx.createOscillator();
    lfoB.frequency.value = 0.29;
    const lfoBGain = ctx.createGain();
    lfoBGain.gain.value = 110;
    lfoB.connect(lfoBGain).connect(howlFilterA.frequency);
    lfoB.start();
    howlSrc.connect(howlFilterA).connect(howlGain);
    howlSrc.connect(howlFilterB).connect(howlGain);
    howlGain.connect(corePanner);
    howlSrc.start();

    // 2. Local listener head-tracked wind shear (tracks local wind in POV or camera!)
    const shearSrc = ctx.createBufferSource();
    shearSrc.buffer = noiseBuf;
    shearSrc.loop = true;
    const localShearFilter = ctx.createBiquadFilter();
    localShearFilter.type = 'bandpass';
    localShearFilter.frequency.value = 480;
    localShearFilter.Q.value = 1.8;
    const localShearGain = ctx.createGain();
    localShearGain.gain.value = 0.08;
    shearSrc.connect(localShearFilter).connect(localShearGain).connect(master);
    shearSrc.start();

    // 3. Supercell rain/hiss ambience bed
    const rainSrc = ctx.createBufferSource();
    rainSrc.buffer = noiseBuf;
    rainSrc.loop = true;
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'highpass';
    rainFilter.frequency.value = 1900;
    const rainGain = ctx.createGain();
    rainGain.gain.value = 0.06;
    rainSrc.connect(rainFilter).connect(rainGain).connect(master);
    rainSrc.start();

    this.ctx = ctx;
    this.noiseBuf = noiseBuf;
    this.master = master;
    this.corePanner = corePanner;
    this.roarFilter = roarFilter;
    this.roarGain = roarGain;
    this.howlFilterA = howlFilterA;
    this.howlFilterB = howlFilterB;
    this.howlGain = howlGain;
    this.localShearFilter = localShearFilter;
    this.localShearGain = localShearGain;
    this.rainGain = rainGain;
  }

  setEnabled(on) {
    this.enabled = Boolean(on);
    if (this.enabled) {
      this._ensure();
      if (this.ctx?.state === 'suspended') this.ctx.resume().catch(() => {});
    }
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.enabled ? 0.52 : 0.0, this.ctx.currentTime, 0.08);
    }
  }

  updateListener(eye, forward, up = [0, 1, 0]) {
    if (!this.ctx) return;
    const l = this.ctx.listener;
    const t = this.ctx.currentTime;
    if (l.positionX) {
      l.positionX.setTargetAtTime(eye[0], t, 0.03);
      l.positionY.setTargetAtTime(eye[1], t, 0.03);
      l.positionZ.setTargetAtTime(eye[2], t, 0.03);
      l.forwardX.setTargetAtTime(forward[0], t, 0.03);
      l.forwardY.setTargetAtTime(forward[1], t, 0.03);
      l.forwardZ.setTargetAtTime(forward[2], t, 0.03);
      l.upX.setTargetAtTime(up[0], t, 0.03);
      l.upY.setTargetAtTime(up[1], t, 0.03);
      l.upZ.setTargetAtTime(up[2], t, 0.03);
    } else if (l.setPosition) {
      l.setPosition(eye[0], eye[1], eye[2]);
      l.setOrientation(forward[0], forward[1], forward[2], up[0], up[1], up[2]);
    }
  }

  updateStorm(coreX, coreZ, vMax, swirlRatio, localWindSpeed, playbackMode) {
    if (!this.enabled || !this.ctx || !this.corePanner) return;
    const t = this.ctx.currentTime;
    const p = this.corePanner;
    if (p.positionX) {
      p.positionX.setTargetAtTime(coreX, t, 0.05);
      p.positionY.setTargetAtTime(18, t, 0.05);
      p.positionZ.setTargetAtTime(coreZ, t, 0.05);
    } else if (p.setPosition) {
      p.setPosition(coreX, 18, coreZ);
    }

    const active = playbackMode === PLAY_PAUSE ? 0.14 : 1.0;
    const intensity = Math.min(1.45, Math.max(0.18, vMax / 78));
    const localNorm = Math.min(1.3, Math.max(0.05, localWindSpeed / 65));

    this.roarFilter.frequency.setTargetAtTime(75 + intensity * 85, t, 0.15);
    this.roarGain.gain.setTargetAtTime((0.55 + intensity * 0.65) * active, t, 0.15);
    this.howlFilterA.frequency.setTargetAtTime(210 + intensity * 240 + swirlRatio * 90, t, 0.15);
    this.howlFilterB.frequency.setTargetAtTime(480 + intensity * 460, t, 0.15);
    this.howlGain.gain.setTargetAtTime((0.18 + intensity * 0.34) * active, t, 0.15);

    // Local wind shear screams louder when riding inside a ragdoll/roof!
    this.localShearFilter.frequency.setTargetAtTime(260 + localNorm * 720, t, 0.10);
    this.localShearGain.gain.setTargetAtTime((0.04 + localNorm * 0.36) * active, t, 0.10);
    this.rainGain.gain.setTargetAtTime((0.04 + intensity * 0.08) * active, t, 0.25);
  }

  playEvents(buf, floatCount) {
    if (!this.enabled || !this.ctx || !this.noiseBuf || floatCount < AUDIO_EVENT_STRIDE) return;
    const now = this.ctx.currentTime;
    if (now - this.lastBurstT > 0.25) {
      this.burstCount = 0;
      this.lastBurstT = now;
    }
    const nEvt = Math.floor(floatCount / AUDIO_EVENT_STRIDE);
    for (let i = 0; i < nEvt; i++) {
      if (this.activeVoices >= this.maxVoices || this.burstCount >= 4) break;
      const o = i * AUDIO_EVENT_STRIDE;
      const x = buf[o], y = buf[o + 1], z = buf[o + 2];
      const intensity = Math.max(0.12, Math.min(1.0, buf[o + 3]));
      const mat = Math.round(buf[o + 4]);
      const evt = Math.round(buf[o + 5]);
      this._spawnEventVoice(x, y, z, intensity, mat, evt);
      this.burstCount++;
    }
  }

  _spawnEventVoice(x, y, z, intensity, mat, evt) {
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const panner = this._makePanner(x, y, z, 18, 360);
    panner.connect(this.master);

    this.activeVoices++;
    let maxDur = 0.28;

    if (evt === EVT_BREAKUP) {
      // Structural tearing snap + staggered splinter crackles + low groan
      maxDur = 0.52;
      const crackCount = mat === MAT_METAL ? 2 : 3;
      for (let k = 0; k < crackCount; k++) {
        const dt = k * (0.04 + Math.random() * 0.055);
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuf;
        const flt = ctx.createBiquadFilter();
        flt.type = 'bandpass';
        flt.frequency.value = mat === MAT_METAL ? (1600 + k * 700) : (680 + Math.random() * 1100);
        flt.Q.value = mat === MAT_METAL ? 6.5 : 3.2;
        const g = ctx.createGain();
        const peak = (mat === MAT_WOOD ? 0.58 : 0.45) * intensity * (1 - k * 0.22);
        g.gain.setValueAtTime(0.001, now + dt);
        g.gain.linearRampToValueAtTime(peak, now + dt + 0.006);
        g.gain.exponentialRampToValueAtTime(0.001, now + dt + 0.14);
        src.connect(flt).connect(g).connect(panner);
        src.start(now + dt, Math.random() * 1.8, 0.18);
      }
      // Low body rip/groan
      const osc = ctx.createOscillator();
      osc.type = mat === MAT_METAL ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(mat === MAT_METAL ? 190 : 108, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.36);
      const og = ctx.createGain();
      og.gain.setValueAtTime(0.001, now);
      og.gain.linearRampToValueAtTime(0.28 * intensity, now + 0.02);
      og.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
      osc.connect(og).connect(panner);
      osc.start(now);
      osc.stop(now + 0.42);
    } else if (mat === MAT_METAL) {
      // Metallic clang: inharmonic partials + bright short burst
      maxDur = 0.42;
      const freqs = [312, 594, 986];
      for (let k = 0; k < freqs.length; k++) {
        const osc = ctx.createOscillator();
        osc.type = k === 0 ? 'triangle' : 'square';
        const f = freqs[k] * (0.9 + Math.random() * 0.2);
        osc.frequency.setValueAtTime(f, now);
        osc.frequency.exponentialRampToValueAtTime(f * 0.94, now + 0.32);
        const og = ctx.createGain();
        og.gain.setValueAtTime(0.001, now);
        og.gain.linearRampToValueAtTime((0.16 / (k + 1)) * intensity, now + 0.004);
        og.gain.exponentialRampToValueAtTime(0.001, now + 0.28 - k * 0.06);
        osc.connect(og).connect(panner);
        osc.start(now);
        osc.stop(now + 0.34);
      }
    } else if (mat === MAT_SOFT) {
      // Heavy damped thud (ragdoll / hay bale)
      maxDur = 0.24;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(118, now);
      osc.frequency.exponentialRampToValueAtTime(38, now + 0.16);
      const og = ctx.createGain();
      og.gain.setValueAtTime(0.001, now);
      og.gain.linearRampToValueAtTime(0.38 * intensity, now + 0.008);
      og.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.connect(og).connect(panner);
      osc.start(now);
      osc.stop(now + 0.20);
    } else {
      // Woody impact knock
      maxDur = 0.22;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const flt = ctx.createBiquadFilter();
      flt.type = 'bandpass';
      flt.frequency.value = 280 + Math.random() * 240;
      flt.Q.value = 4.2;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.42 * intensity, now + 0.005);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
      src.connect(flt).connect(g).connect(panner);
      src.start(now, Math.random() * 2.0, 0.16);
    }

    window.setTimeout(() => {
      try { panner.disconnect(); } catch {}
      this.activeVoices = Math.max(0, this.activeVoices - 1);
    }, Math.ceil((maxDur + 0.08) * 1000));
  }

  triggerThunder(x = 0, y = 90, z = -40) {
    if (!this.enabled || !this.ctx || !this.noiseBuf || !this.master) return;
    const ctx = this.ctx;
    const now = ctx.currentTime + 0.18;
    const panner = this._makePanner(x, y, z, 80, 700);
    panner.connect(this.master);

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const flt = ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(420, now);
    flt.frequency.exponentialRampToValueAtTime(68, now + 2.4);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.85, now + 0.09);
    g.gain.exponentialRampToValueAtTime(0.32, now + 0.7);
    g.gain.exponentialRampToValueAtTime(0.001, now + 2.6);
    src.connect(flt).connect(g).connect(panner);
    src.start(now, Math.random() * 0.4, 2.8);

    window.setTimeout(() => {
      try { panner.disconnect(); } catch {}
    }, 3200);
  }
}
