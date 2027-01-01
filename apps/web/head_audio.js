// Head 3D — Real-time Glottal + 3-Formant Vocal-Tract & Mastication Audio Engine
// Driven strictly by Blood ECS biomechanical telemetry (F0, F1, F2, F3, nasality, aspiration, bite_impulse).

export class HeadAudioEngine {
  constructor() {
    this.ctx = null;
    this.enabled = false;
    this.masterGain = 0.28;
    this._lastBiteAt = 0;
  }

  _ensureGraph() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;

    // Master output with gentle lowpass + soft clipper
    this.master = ctx.createGain();
    this.master.gain.value = 0.0;

    const warmth = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i / 127.5) - 1;
      curve[i] = Math.tanh(x * 1.45) * 0.85;
    }
    warmth.curve = curve;

    const outLP = ctx.createBiquadFilter();
    outLP.type = 'lowpass';
    outLP.frequency.value = 3800;
    outLP.Q.value = 0.7;

    warmth.connect(outLP);
    outLP.connect(this.master);
    this.master.connect(ctx.destination);

    // Glottal pulse excitation (sawtooth + subtle sub-harmonic + 5.2 Hz vibrato LFO)
    this.glottal = ctx.createOscillator();
    this.glottal.type = 'sawtooth';
    this.glottal.frequency.value = 128;

    this.sub = ctx.createOscillator();
    this.sub.type = 'triangle';
    this.sub.frequency.value = 64;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.20;

    this.lfo = ctx.createOscillator();
    this.lfo.type = 'sine';
    this.lfo.frequency.value = 5.2;
    this.lfoGain = ctx.createGain();
    this.lfoGain.gain.value = 2.6;
    this.lfo.connect(this.lfoGain);
    this.lfoGain.connect(this.glottal.frequency);

    this.voiceEnv = ctx.createGain();
    this.voiceEnv.gain.value = 0.0;
    this.glottal.connect(this.voiceEnv);
    this.sub.connect(subGain);
    subGain.connect(this.voiceEnv);

    // 3 parallel vocal-tract formant resonators (F1, F2, F3)
    const mkFormant = (freq, q, g) => {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = freq;
      bp.Q.value = q;
      const gn = ctx.createGain();
      gn.gain.value = g;
      this.voiceEnv.connect(bp);
      bp.connect(gn);
      gn.connect(warmth);
      return bp;
    };
    this.f1 = mkFormant(520, 6.5, 1.35);
    this.f2 = mkFormant(1380, 9.0, 0.95);
    this.f3 = mkFormant(2580, 11.0, 0.45);

    // Parallel nasal murmur branch (260 Hz)
    this.nasalFilter = ctx.createBiquadFilter();
    this.nasalFilter.type = 'bandpass';
    this.nasalFilter.frequency.value = 260;
    this.nasalFilter.Q.value = 4.0;
    this.nasalGain = ctx.createGain();
    this.nasalGain.gain.value = 0.0;
    this.voiceEnv.connect(this.nasalFilter);
    this.nasalFilter.connect(this.nasalGain);
    this.nasalGain.connect(warmth);

    // Looping white-noise buffer for aspiration / breath & bite click
    const len = ctx.sampleRate * 2;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

    this.breathSrc = ctx.createBufferSource();
    this.breathSrc.buffer = this.noiseBuf;
    this.breathSrc.loop = true;
    this.breathFilter = ctx.createBiquadFilter();
    this.breathFilter.type = 'bandpass';
    this.breathFilter.frequency.value = 1100;
    this.breathFilter.Q.value = 2.2;
    this.breathGain = ctx.createGain();
    this.breathGain.gain.value = 0.0;
    this.breathSrc.connect(this.breathFilter);
    this.breathFilter.connect(this.breathGain);
    this.breathGain.connect(warmth);

    this.biteTarget = warmth;

    this.glottal.start();
    this.sub.start();
    this.lfo.start();
    this.breathSrc.start();
  }

  async setEnabled(on) {
    this.enabled = Boolean(on);
    if (this.enabled) {
      this._ensureGraph();
      if (this.ctx && this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
    }
    if (this.ctx && this.master) {
      this.master.gain.setTargetAtTime(this.enabled ? this.masterGain : 0.0, this.ctx.currentTime, 0.03);
    }
  }

  setMasterGain(g) {
    this.masterGain = Math.max(0, Math.min(1, g));
    if (this.ctx && this.master && this.enabled) {
      this.master.gain.setTargetAtTime(this.masterGain, this.ctx.currentTime, 0.03);
    }
  }

  _triggerBite(strength) {
    const ctx = this.ctx;
    if (!ctx || !this.noiseBuf || !this.biteTarget) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(950, now);
    bp.Q.value = 3.5;
    const g = ctx.createGain();
    const peak = Math.min(0.6, 0.22 + strength * 0.38);
    g.gain.setValueAtTime(peak, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.022);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.biteTarget);
    src.start(now);
    src.stop(now + 0.026);
  }

  update(tel) {
    if (!this.enabled || !this.ctx || !tel || tel.length < 27) return;
    const now = this.ctx.currentTime;
    const amp = tel[19];
    const f0 = Math.max(70, Math.min(340, tel[20]));
    const f1 = Math.max(240, Math.min(900, tel[21]));
    const f2 = Math.max(700, Math.min(2600, tel[22]));
    const f3 = Math.max(2000, Math.min(3300, tel[23]));
    const nasality = Math.max(0, Math.min(1, tel[24]));
    const aspiration = Math.max(0, Math.min(0.5, tel[25]));
    const bite = tel[26];

    this.glottal.frequency.setTargetAtTime(f0, now, 0.03);
    this.sub.frequency.setTargetAtTime(f0 * 0.5, now, 0.03);
    this.voiceEnv.gain.setTargetAtTime(amp * 0.48, now, 0.03);
    this.f1.frequency.setTargetAtTime(f1, now, 0.03);
    this.f2.frequency.setTargetAtTime(f2, now, 0.03);
    this.f3.frequency.setTargetAtTime(f3, now, 0.03);
    this.nasalGain.gain.setTargetAtTime(nasality * amp * 0.72, now, 0.03);
    this.breathFilter.frequency.setTargetAtTime(f2 * 0.85, now, 0.04);
    this.breathGain.gain.setTargetAtTime(aspiration * 0.16, now, 0.04);

    if (bite > 0.25 && (now - this._lastBiteAt) > 0.18) {
      this._lastBiteAt = now;
      this._triggerBite(bite);
    }
  }

  destroy() {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
