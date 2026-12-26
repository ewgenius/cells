// Bloodstream ("Them") — Zero-dependency Web Audio API procedural bio-audio engine
// Matches examples/bloodstream/sim.blood ABI_VERSION = 2 float strides byte-for-byte.

const WORLD_W = 1280;

// Exact float strides & offsets (ABI_VERSION = 2)
const STRIDE_LOBE = 18;
const LOBE_CX = 0;
const LOBE_INFL = 6;
const LOBE_HEART_PHASE = 7;
const LOBE_PRESSURE = 12;
const LOBE_DEATH_CAUSE = 15;

const STRIDE_ORGAN = 12;
const ORG_HEART = 1;
const ORG_X = 0;
const ORG_KIND = 3;
const ORG_LOBE_IDX = 4;
const ORG_PHASE = 5;
const ORG_INFL = 9;
const ORG_EXTRA0 = 10; // shared_count (1, 2, or 3)
const ORG_EXTRA1 = 11; // actual_bpm (0 when stopped/dead, 60..165 live)

const TEL_AVG_INFLAMMATION = 4;
const TEL_BACTERIA = 10;
const TEL_WOUNDS = 11;
const TEL_CLOTS_SEALED = 12;
const TEL_BACTERIA_KILLED = 13;
const TEL_AVG_PRESSURE = 24;
const TEL_DEAD_LOBES = 28;
const TEL_ORGANISM_DEATH_CAUSE = 29;

const LUB_PHASE = 0.06;
const DUB_PHASE = 0.30;

const LOBE_DETUNE_OFFSETS = [
  0.000, -0.045, 0.042, -0.025, 0.058, -0.058,
  0.024, -0.015, 0.036, -0.050, 0.050, -0.035,
];

const AUDIO_CUE_STRIDE = 10;
const AUDIO_CUE_CRY = 1;
const AUDIO_CUE_SCREAM = 2;
const AUDIO_CUE_WHIMPER = 3;
const AUDIO_CUE_GASP = 4;
const AUDIO_CUE_GROAN = 5;
const AUDIO_CUE_ARTIFACT = 6;
const AUDIO_CUE_VICTORY = 7;
const AUDIO_CUE_CYST_POP = 8;

function makeVocalDriveCurve(samples = 256) {
  const curve = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    const x = (i / (samples - 1)) * 2 - 1;
    // Asymmetric soft saturation mimics glottal rasp & harmonic bite
    curve[i] = Math.tanh(x * 2.8 + x * x * 0.28);
  }
  return curve;
}

const ORG_MOUTH = 5;
const ORG_LOOK = 7; // packed vocal_distress for ORG_MOUTH
const LOBE_O2 = 4;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function panFromWorldX(worldX) {
  if (!Number.isFinite(worldX)) return 0;
  return clamp((worldX / WORLD_W) * 2 - 1, -0.85, 0.85);
}

function crossedPhase(prev, curr, target) {
  if (curr >= prev) {
    return prev < target && curr >= target;
  }
  // Only treat large backward jumps as forward wrap past 1.0 -> 0.0
  // so tiny jitter or a reset from mid-cycle never triggers a false beat.
  if (prev - curr > 0.5) {
    return prev < target || curr >= target;
  }
  return false;
}

export class BioAudioEngine {
  constructor(options = {}) {
    const opts = options || {};
    this._audioContextClass =
      opts.audioContextClass !== undefined
        ? opts.audioContextClass
        : typeof globalThis !== 'undefined'
          ? globalThis.AudioContext || globalThis.webkitAudioContext || null
          : null;

    this._muted = Boolean(opts.muted);
    this._volume = clamp(Number.isFinite(opts.volume) ? opts.volume : 0.65, 0, 1);

    this._ctx = null;
    this._masterGain = null;
    this._compressor = null;
    this._noiseBuf = null;
    this._pinkBuf = null;
    this._bubbleBuf = null;

    // Continuous beds
    this._infectionSrc = null;
    this._infectionFilter = null;
    this._infectionGain = null;

    this._rewindSrc = null;
    this._rewindFilter = null;
    this._rewindGain = null;

    // Flatline monitor state
    this._flatlineActive = false;
    this._flatlineOsc = null;
    this._flatlineHarm = null;
    this._flatlineGain = null;
    this._flatlineHarmGain = null;

    // ECS tracking state
    this._prevNLobes = 0;
    this._prevPhases = [];
    this._prevNHearts = 0;
    this._prevHeartPhases = [];
    this._prevTelValid = false;
    this._prevClots = 0;
    this._prevKilled = 0;
    this._prevDeadLobes = 0;

    // Drip & LFO accumulators
    this._dripTimer = 0;
    this._nextDripInterval = 0.9;
    this._vocalDriveCurve = null;
    this._rewindClock = 0;

    // Rate limit timestamps (ms)
    this._lastTimes = Object.create(null);

    this._disposed = false;
  }

  unlock() {
    if (this._disposed) return false;
    if (!this._audioContextClass) return false;

    if (!this._ctx) {
      let ctx;
      try {
        ctx = new this._audioContextClass();
      } catch (_err) {
        return false;
      }
      this._ctx = ctx;
      this._buildGraph(ctx);
    }

    if (this._ctx && typeof this._ctx.resume === 'function' && this._ctx.state === 'suspended') {
      try {
        const res = this._ctx.resume();
        if (res && typeof res.catch === 'function') {
          res.catch(() => {});
        }
      } catch (_err) {
        // Ignore resume errors in restricted autoplay environments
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

  dispose() {
    if (this._disposed) return;
    this._disposed = true;

    this._stopFlatline();
    this._safeStop(this._infectionSrc);
    this._safeStop(this._rewindSrc);
    this._safeDisconnect(this._infectionSrc);
    this._safeDisconnect(this._infectionFilter);
    this._safeDisconnect(this._infectionGain);
    this._safeDisconnect(this._rewindSrc);
    this._safeDisconnect(this._rewindFilter);
    this._safeDisconnect(this._rewindGain);
    this._safeDisconnect(this._compressor);
    this._safeDisconnect(this._masterGain);

    this._infectionSrc = null;
    this._infectionFilter = null;
    this._infectionGain = null;
    this._rewindSrc = null;
    this._rewindFilter = null;
    this._rewindGain = null;
    this._compressor = null;
    this._masterGain = null;
    this._noiseBuf = null;
    this._pinkBuf = null;
    this._bubbleBuf = null;

    const ctx = this._ctx;
    this._ctx = null;
    if (ctx && typeof ctx.close === 'function') {
      try {
        const res = ctx.close();
        if (res && typeof res.catch === 'function') {
          res.catch(() => {});
        }
      } catch (_err) {
        // Ignore close errors
      }
    }
  }

  destroy() {
    this.dispose();
  }

  // ── Internal Audio Graph Helpers ──────────────────────────────────────────

  _buildGraph(ctx) {
    const masterGain = ctx.createGain();
    masterGain.gain.value = this._muted ? 0 : this._volume * 0.9;
    masterGain.connect(ctx.destination);
    this._masterGain = masterGain;

    if (typeof ctx.createDynamicsCompressor === 'function') {
      const comp = ctx.createDynamicsCompressor();
      if (comp.threshold) comp.threshold.value = -14;
      if (comp.knee) comp.knee.value = 18;
      if (comp.ratio) comp.ratio.value = 4;
      if (comp.attack) comp.attack.value = 0.005;
      if (comp.release) comp.release.value = 0.12;
      comp.connect(masterGain);
      this._compressor = comp;
    } else {
      this._compressor = masterGain;
    }

    this._noiseBuf = this._createWhiteNoiseBuffer(ctx, 2.0);
    this._pinkBuf = this._createPinkNoiseBuffer(ctx, 2.0);
    this._bubbleBuf = this._createBubbleNoiseBuffer(ctx, 3.0);

    // Continuous infection / inflammation sizzle bed (silent when healthy)
    const infSrc = ctx.createBufferSource();
    infSrc.buffer = this._bubbleBuf;
    infSrc.loop = true;

    const infFilter = ctx.createBiquadFilter();
    infFilter.type = 'bandpass';
    infFilter.frequency.value = 540;
    if (infFilter.Q) infFilter.Q.value = 2.2;

    const infGain = ctx.createGain();
    infGain.gain.value = 0;

    infSrc.connect(infFilter);
    infFilter.connect(infGain);
    infGain.connect(this._compressor);
    infSrc.start(ctx.currentTime || 0);

    this._infectionSrc = infSrc;
    this._infectionFilter = infFilter;
    this._infectionGain = infGain;

    // Continuous rewind reverse-whoosh bed (silent during normal play)
    const rewSrc = ctx.createBufferSource();
    rewSrc.buffer = this._pinkBuf;
    rewSrc.loop = true;

    const rewFilter = ctx.createBiquadFilter();
    rewFilter.type = 'bandpass';
    rewFilter.frequency.value = 480;
    if (rewFilter.Q) rewFilter.Q.value = 1.9;

    const rewGain = ctx.createGain();
    rewGain.gain.value = 0;

    rewSrc.connect(rewFilter);
    rewFilter.connect(rewGain);
    rewGain.connect(this._compressor);
    rewSrc.start(ctx.currentTime || 0);

    this._rewindSrc = rewSrc;
    this._rewindFilter = rewFilter;
    this._rewindGain = rewGain;
  }

  _createWhiteNoiseBuffer(ctx, seconds) {
    const sr = ctx.sampleRate || 44100;
    const len = Math.max(1, Math.floor(sr * seconds));
    const buf = ctx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    // Deterministic xorshift32 for reproducible organic noise texture
    let s = 0x9e3779b9;
    for (let i = 0; i < len; i++) {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      data[i] = ((s >>> 0) / 0xffffffff) * 2 - 1;
    }
    return buf;
  }

  _createPinkNoiseBuffer(ctx, seconds) {
    const sr = ctx.sampleRate || 44100;
    const len = Math.max(1, Math.floor(sr * seconds));
    const buf = ctx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    let s = 0x85ebca6b;
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      const white = ((s >>> 0) / 0xffffffff) * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    }
    return buf;
  }

  _createBubbleNoiseBuffer(ctx, seconds) {
    const sr = ctx.sampleRate || 44100;
    const len = Math.max(1, Math.floor(sr * seconds));
    const buf = ctx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    let s = 0xc2b2ae35;
    let lp = 0;
    for (let i = 0; i < len; i++) {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      const w = ((s >>> 0) / 0xffffffff) * 2 - 1;
      lp = lp * 0.84 + w * 0.16;
      // Sparse bubbling amplitude modulation
      const t = i / sr;
      const mod = 0.45 + 0.55 * Math.pow(0.5 + 0.5 * Math.sin(t * 2 * Math.PI * 5.7 + Math.sin(t * 17.3) * 1.4), 2);
      data[i] = lp * mod * 1.35;
    }
    // Stamp soft random wet micro-bubbles for tactile sizzling texture
    const numBubbles = Math.floor(seconds * 26);
    for (let b = 0; b < numBubbles; b++) {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      const start = ((s >>> 0) / 0xffffffff) * (len - Math.floor(sr * 0.03));
      const idx0 = Math.floor(start);
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      const freq = 320 + ((s >>> 0) / 0xffffffff) * 680;
      const dur = Math.floor(sr * 0.018);
      for (let j = 0; j < dur && idx0 + j < len; j++) {
        const u = j / dur;
        const env = Math.sin(u * Math.PI);
        const phase = 2 * Math.PI * (freq * (1 + u * 0.85)) * (j / sr);
        data[idx0 + j] += Math.sin(phase) * env * 0.18;
      }
    }
    return buf;
  }

  _applyMasterGain() {
    if (!this._ctx || !this._masterGain) return;
    const target = this._muted ? 0 : this._volume * 0.9;
    const now = this._now();
    this._setParamTarget(this._masterGain.gain, target, now, 0.015);
  }

  _canPlay() {
    return Boolean(this._ctx && !this._disposed && !this._muted && this._volume > 0 && this._compressor);
  }

  _now() {
    return this._ctx ? this._ctx.currentTime || 0 : 0;
  }

  _rateOk(key, minMs) {
    const t = nowMs();
    const prev = this._lastTimes[key];
    if (prev !== undefined && t - prev < minMs) return false;
    this._lastTimes[key] = t;
    return true;
  }

  _makePanDest(pan) {
    const ctx = this._ctx;
    const clamped = clamp(Number.isFinite(pan) ? pan : 0, -0.85, 0.85);
    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = clamped;
      panner.connect(this._compressor);
      return panner;
    }
    return this._compressor;
  }

  _setParamTarget(param, target, now, tau) {
    if (!param) return;
    if (typeof param.setTargetAtTime === 'function') {
      param.setTargetAtTime(target, now, tau);
    } else if (typeof param.setValueAtTime === 'function') {
      param.setValueAtTime(target, now);
    } else {
      param.value = target;
    }
  }

  _setAt(param, value, time) {
    if (!param) return;
    if (typeof param.setValueAtTime === 'function') {
      param.setValueAtTime(value, time);
    } else {
      param.value = value;
    }
  }

  _expRamp(param, value, time) {
    if (!param) return;
    const safe = Math.max(0.0001, value);
    if (typeof param.exponentialRampToValueAtTime === 'function') {
      param.exponentialRampToValueAtTime(safe, time);
    } else if (typeof param.linearRampToValueAtTime === 'function') {
      param.linearRampToValueAtTime(safe, time);
    } else {
      param.value = safe;
    }
  }

  _linRamp(param, value, time) {
    if (!param) return;
    if (typeof param.linearRampToValueAtTime === 'function') {
      param.linearRampToValueAtTime(value, time);
    } else if (typeof param.setValueAtTime === 'function') {
      param.setValueAtTime(value, time);
    } else {
      param.value = value;
    }
  }

  _safeCancel(param, now) {
    if (param && typeof param.cancelScheduledValues === 'function') {
      try {
        param.cancelScheduledValues(now);
      } catch (_err) {
        // Ignore
      }
    }
  }

  _safeStop(node, time) {
    if (!node || typeof node.stop !== 'function') return;
    try {
      if (time !== undefined) node.stop(time);
      else node.stop();
    } catch (_err) {
      // Ignore already-stopped nodes
    }
  }

  _safeDisconnect(node) {
    if (!node || typeof node.disconnect !== 'function') return;
    try {
      node.disconnect();
    } catch (_err) {
      // Ignore
    }
  }

  _playNoiseBurst({
    buf = this._noiseBuf,
    filterType = 'bandpass',
    freqStart = 800,
    freqEnd = 400,
    q = 1.5,
    gain = 0.2,
    attack = 0.005,
    dur = 0.1,
    dest = this._compressor,
    offset = undefined,
    playbackRate = 1.0,
  }) {
    if (!buf) return;
    const ctx = this._ctx;
    const now = this._now();

    const src = ctx.createBufferSource();
    src.buffer = buf;
    if (src.playbackRate) src.playbackRate.value = playbackRate;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    if (filter.Q) filter.Q.value = q;
    this._setAt(filter.frequency, Math.max(20, freqStart), now);
    if (freqEnd !== freqStart) {
      this._expRamp(filter.frequency, Math.max(20, freqEnd), now + dur);
    }

    const g = ctx.createGain();
    this._setAt(g.gain, 0.0001, now);
    this._linRamp(g.gain, gain, now + attack);
    this._expRamp(g.gain, 0.0001, now + dur);

    src.connect(filter);
    filter.connect(g);
    g.connect(dest);

    const bufDur = buf.duration || 2.0;
    const maxOffset = Math.max(0, bufDur - dur - 0.02);
    const startOff = offset !== undefined ? clamp(offset, 0, maxOffset) : Math.random() * maxOffset;
    if (typeof src.start === 'function') {
      try {
        src.start(now, startOff, dur + 0.02);
      } catch (_err) {
        src.start(now);
      }
    }
    this._safeStop(src, now + dur + 0.03);
  }

  // ── ECS-Synced Continuous Audio Update ────────────────────────────────────

  updateFromEcs(lobes, nLobes, organs, nOrgans, tel, dt = 0.016, rewinding = false) {
    // Support legacy 5-arg signature: (lobes, nLobes, tel, dt, rewinding)
    const isLegacyCall =
      arguments.length <= 5 ||
      (organs && organs.length === 30 && typeof nOrgans === 'number' && nOrgans > 0 && nOrgans < 1);

    let organsArg = organs;
    let nOrgansArg = nOrgans;
    let telArg = tel;
    let dtArg = dt;
    let rewindingArg = rewinding;
    if (isLegacyCall) {
      telArg = organs;
      dtArg = nOrgans !== undefined ? nOrgans : 0.016;
      rewindingArg = Boolean(tel);
      organsArg = null;
      nOrgansArg = 0;
    }

    const count = Math.max(0, nLobes | 0);
    const safeDt = clamp(Number.isFinite(dtArg) ? dtArg : 0.016, 0, 0.25);

    // Always track phase & telemetry state even while locked/muted so
    // unmuting or unlocking never emits stale deltas or pops.
    const telArr = telArg && telArg.length >= 30 ? telArg : null;
    const lobeArr = lobes && lobes.length >= count * STRIDE_LOBE ? lobes : null;

    // 1. Telemetry event deltas & flatline state
    const avgInflam = telArr ? telArr[TEL_AVG_INFLAMMATION] || 0 : 0;
    const bacteria = telArr ? telArr[TEL_BACTERIA] || 0 : 0;
    const wounds = telArr ? telArr[TEL_WOUNDS] || 0 : 0;
    const clotsSealed = telArr ? telArr[TEL_CLOTS_SEALED] || 0 : 0;
    const bacteriaKilled = telArr ? telArr[TEL_BACTERIA_KILLED] || 0 : 0;
    const avgPressure = telArr ? telArr[TEL_AVG_PRESSURE] || 0 : 0;
    const deadLobes = telArr ? telArr[TEL_DEAD_LOBES] || 0 : 0;
    const orgDeathCause = telArr ? telArr[TEL_ORGANISM_DEATH_CAUSE] || 0 : 0;

    if (telArr) {
      if (!this._prevTelValid) {
        this._prevTelValid = true;
        this._prevClots = clotsSealed;
        this._prevKilled = bacteriaKilled;
        this._prevDeadLobes = deadLobes;
      } else {
        if (clotsSealed > this._prevClots && !rewindingArg && this._canPlay()) {
          this._playClotSeal();
        }
        this._prevClots = clotsSealed;

        if (bacteriaKilled > this._prevKilled && !rewindingArg && this._canPlay()) {
          this._playPhagocyteKill();
        }
        this._prevKilled = bacteriaKilled;

        if (deadLobes > this._prevDeadLobes && !rewindingArg && this._canPlay()) {
          this._playLobeDeathGroan();
        }
        this._prevDeadLobes = deadLobes;
      }
    }

    // 2. Heartbeat synthesis — synced to every unique ORG_HEART when organs are supplied
    const hasOrgans = Boolean(organsArg && typeof organsArg.length === 'number');
    if (hasOrgans) {
      const safeOCount = Math.min(
        Math.max(0, nOrgansArg | 0),
        Math.floor(organsArg.length / STRIDE_ORGAN),
      );
      const heartBases = [];
      let aliveHearts = 0;
      for (let i = 0; i < safeOCount; i++) {
        const base = i * STRIDE_ORGAN;
        if (Math.round(organsArg[base + ORG_KIND]) !== ORG_HEART) continue;
        heartBases.push(base);
        const bpm = organsArg[base + ORG_EXTRA1];
        if (Number.isFinite(bpm) && bpm > 0.5) aliveHearts++;
      }

      const hCount = heartBases.length;
      const prevHCount = this._prevNHearts;
      if (hCount !== prevHCount) {
        const next = new Array(hCount);
        for (let h = 0; h < hCount; h++) {
          if (h < this._prevHeartPhases.length) {
            next[h] = this._prevHeartPhases[h];
          } else {
            // Seed newly added heart to its current phase so grafting never pops
            next[h] = organsArg[heartBases[h] + ORG_PHASE] || 0;
          }
        }
        this._prevHeartPhases = next;
        this._prevNHearts = hCount;
      }

      const normScale = 1 / Math.sqrt(Math.max(1, aliveHearts));
      for (let h = 0; h < hCount; h++) {
        const base = heartBases[h];
        const hx = organsArg[base + ORG_X];
        const lobeIdx = Math.round(organsArg[base + ORG_LOBE_IDX] || 0);
        const phase = organsArg[base + ORG_PHASE] || 0;
        const infl = Number.isFinite(organsArg[base + ORG_INFL]) ? organsArg[base + ORG_INFL] : 0;
        const sharedCount = clamp(Math.round(organsArg[base + ORG_EXTRA0] || 1), 1, 3);
        const actualBpm = organsArg[base + ORG_EXTRA1];

        const prev = this._prevHeartPhases[h] !== undefined ? this._prevHeartPhases[h] : phase;
        this._prevHeartPhases[h] = phase;

        if (h >= prevHCount) continue;
        if (!Number.isFinite(actualBpm) || actualBpm <= 0.5) continue;
        if (rewindingArg || !this._canPlay()) continue;

        const pan = panFromWorldX(Number.isFinite(hx) ? hx : 640);
        // Deeper, fuller pitch for shared hearts (×0.88 for 2-way, ×0.78 for 3-way)
        const sharedPitch = sharedCount === 3 ? 0.78 : sharedCount === 2 ? 0.88 : 1.0;
        const detuneRatio = sharedPitch * (1 + (LOBE_DETUNE_OFFSETS[h % LOBE_DETUNE_OFFSETS.length] || 0));
        const lobePress = lobeArr && lobeIdx >= 0 && lobeIdx < count
          ? (lobeArr[lobeIdx * STRIDE_LOBE + LOBE_PRESSURE] || 120)
          : 120;
        const pressScale = sharedCount >= 2 ? 1.0 : clamp(lobePress / 120, 0.35, 1.25);
        const sharedGain = sharedCount === 3 ? 1.22 : sharedCount === 2 ? 1.1 : 1.0;
        const gainScale = pressScale * sharedGain * normScale;

        if (crossedPhase(prev, phase, LUB_PHASE)) {
          this._playLub(pan, gainScale, detuneRatio, infl);
        }
        if (crossedPhase(prev, phase, DUB_PHASE)) {
          this._playDub(pan, gainScale, detuneRatio, infl);
        }
      }
    } else {
      // Backwards-compatible per-lobe phase tracking & heartbeat synthesis
      const prevCount = this._prevNLobes;
      const resized = count !== prevCount;
      if (resized) {
        const next = new Array(count);
        for (let i = 0; i < count; i++) {
          if (i < this._prevPhases.length) {
            next[i] = this._prevPhases[i];
          } else if (lobeArr) {
            next[i] = lobeArr[i * STRIDE_LOBE + LOBE_HEART_PHASE] || 0;
          } else {
            next[i] = 0;
          }
        }
        this._prevPhases = next;
        this._prevNLobes = count;
      }

      if (lobeArr) {
        let aliveCount = 0;
        for (let i = 0; i < count; i++) {
          if ((lobeArr[i * STRIDE_LOBE + LOBE_DEATH_CAUSE] || 0) <= 0) aliveCount++;
        }
        const normScale = 1 / Math.sqrt(Math.max(1, aliveCount));

        for (let i = 0; i < count; i++) {
          const base = i * STRIDE_LOBE;
          const cx = lobeArr[base + LOBE_CX] || 640;
          const phase = lobeArr[base + LOBE_HEART_PHASE] || 0;
          const pressure = lobeArr[base + LOBE_PRESSURE] || 0;
          const deathCause = lobeArr[base + LOBE_DEATH_CAUSE] || 0;
          const prev = this._prevPhases[i] ?? phase;
          this._prevPhases[i] = phase;

          if (i >= prevCount) continue;
          if (deathCause > 0 || rewindingArg || !this._canPlay()) continue;

          const pan = panFromWorldX(cx);
          const pressScale = clamp(pressure / 120, 0.25, 1.35);
          const gainScale = pressScale * normScale;
          const detuneRatio = 1 + (LOBE_DETUNE_OFFSETS[i % LOBE_DETUNE_OFFSETS.length] || 0);
          const lobeInfl = Number.isFinite(lobeArr[base + LOBE_INFL]) ? lobeArr[base + LOBE_INFL] : 0;

          if (crossedPhase(prev, phase, LUB_PHASE)) {
            this._playLub(pan, gainScale, detuneRatio, lobeInfl);
          }
          if (crossedPhase(prev, phase, DUB_PHASE)) {
            this._playDub(pan, gainScale, detuneRatio, lobeInfl);
          }
        }
      }
    }

    if (!this._ctx || this._disposed) return;

    const now = this._now();

    // 3. Organism flatline EKG tone (880 Hz fading out after ~2.8s, re-arms when tel[29] == 0)
    if (orgDeathCause > 0) {
      if (!this._flatlineActive && !rewindingArg) {
        this._startFlatline();
      } else if (this._flatlineGain && rewindingArg) {
        this._setParamTarget(this._flatlineGain.gain, 0, now, 0.04);
      }
    } else if (this._flatlineActive) {
      this._stopFlatline();
    }

    // 4. Continuous infection / inflammation bio-bed (strictly 0 when healthy)
    if (this._infectionGain && this._infectionFilter) {
      const infectionIntensity = clamp(bacteria / 35 + avgInflam * 0.6, 0, 1);
      const targetGain = rewindingArg || infectionIntensity <= 0.001 ? 0 : infectionIntensity * 0.14;
      this._setParamTarget(this._infectionGain.gain, targetGain, now, 0.09);
      const targetFreq = 420 + infectionIntensity * 500;
      this._setParamTarget(this._infectionFilter.frequency, targetFreq, now, 0.12);
    }

    // 5. Rewind reverse-whoosh bed
    if (this._rewindGain && this._rewindFilter) {
      this._rewindClock += safeDt;
      const rewTarget = rewindingArg ? 0.13 : 0;
      this._setParamTarget(this._rewindGain.gain, rewTarget, now, 0.035);
      if (rewindingArg) {
        const sweep = 620 + Math.sin(this._rewindClock * 11.5) * 280;
        this._setParamTarget(this._rewindFilter.frequency, sweep, now, 0.04);
      }
    }

    // 6. Active bleeding drips
    if (wounds > 0 && avgPressure > 15 && !rewindingArg && this._canPlay()) {
      this._dripTimer += safeDt;
      if (this._dripTimer >= this._nextDripInterval && this._rateOk('drip', 180)) {
        this._dripTimer = 0;
        const ratePerSec = clamp(0.45 + wounds * 0.55 + (avgPressure / 180) * 1.1, 0.5, 4.5);
        const baseInterval = clamp(1 / ratePerSec, 0.22, 2.2);
        this._nextDripInterval = baseInterval * (0.7 + Math.random() * 0.6);
        this._playBloodDrip(clamp(avgPressure / 140, 0.35, 1.1));
      }
    } else {
      this._dripTimer = Math.min(this._dripTimer, 0.2);
    }
  }

  playEcsCues(cues, rewinding = false) {
    if (!cues || !cues.length || rewinding || !this._canPlay()) return;
    const count = Math.floor(cues.length / AUDIO_CUE_STRIDE);
    for (let i = 0; i < count; i++) {
      const b = i * AUDIO_CUE_STRIDE;
      const kind = Math.round(cues[b]);
      const worldX = Number.isFinite(cues[b + 1]) ? cues[b + 1] : 640;
      const intensity = Number.isFinite(cues[b + 2]) ? cues[b + 2] : 0.7;
      const pitch = Number.isFinite(cues[b + 3]) ? cues[b + 3] : 1.0;
      const rasp = Number.isFinite(cues[b + 4]) ? cues[b + 4] : 0.35;
      const muffle = Number.isFinite(cues[b + 5]) ? cues[b + 5] : 0.0;
      const gainMul = Number.isFinite(cues[b + 6]) ? cues[b + 6] : 1.0;
      const dur = Number.isFinite(cues[b + 7]) ? cues[b + 7] : 0.45;
      const vib = Number.isFinite(cues[b + 8]) ? cues[b + 8] : 6.5;
      const trem = Number.isFinite(cues[b + 9]) ? cues[b + 9] : 0.0;
      if (gainMul <= 0.01) continue;

      if (kind === AUDIO_CUE_SCREAM) {
        this._playParamScream({ worldX, intensity, pitch, rasp, muffle, gainMul, dur, vib });
      } else if (kind === AUDIO_CUE_CRY) {
        this._playParamCry({ worldX, intensity, pitch, rasp, muffle, gainMul, dur, vib, trem });
      } else if (kind === AUDIO_CUE_WHIMPER) {
        this._playParamWhimper({ worldX, intensity, pitch, rasp, muffle, gainMul, dur, vib, trem });
      } else if (kind === AUDIO_CUE_GASP) {
        this._playParamGasp({ worldX, intensity, pitch, muffle, gainMul, dur });
      } else if (kind === AUDIO_CUE_GROAN) {
        this._playParamGroan({ worldX, intensity, pitch, rasp, muffle, gainMul, dur, vib, trem });
      } else if (kind === AUDIO_CUE_ARTIFACT) {
        this.playArtifact(cues[b + 2] || 720);
      } else if (kind === AUDIO_CUE_VICTORY) {
        this.playVictory();
      } else if (kind === AUDIO_CUE_CYST_POP) {
        this.playCystPop(cues[b + 2] || 720);
      }
    }
  }

  // ── Organic Heartbeat & Bio Event Voices ──────────────────────────────────

  _playLub(pan, gainScale, detuneRatio, infl = 0) {
    const ctx = this._ctx;
    const now = this._now();
    const dest = this._makePanDest(pan);
    const septic = infl > 0.15 ? clamp((infl - 0.15) / 0.85, 0, 1) : 0;
    const pitchJitter = septic > 0 ? (1 + septic * (0.06 + (Math.random() - 0.5) * 0.09)) : 1;

    // Warm resonant S1 sub-thump (76 -> 40 Hz)
    const osc = ctx.createOscillator();
    osc.type = septic > 0.25 ? 'triangle' : 'sine';
    const f0 = 76 * detuneRatio * pitchJitter;
    const f1 = 40 * detuneRatio * pitchJitter;
    this._setAt(osc.frequency, f0, now);
    this._expRamp(osc.frequency, f1, now + 0.15);

    const g = ctx.createGain();
    const peak = clamp(0.42 * gainScale, 0.05, 0.65);
    this._setAt(g.gain, 0.0001, now);
    this._linRamp(g.gain, peak, now + 0.008);
    this._expRamp(g.gain, 0.0001, now + 0.21);

    osc.connect(g);
    g.connect(dest);
    osc.start(now);
    this._safeStop(osc, now + 0.23);

    // Subtle ragged arrhythmia flutter when heart has endocarditis (infl > 0.15)
    if (septic > 0) {
      const fl = ctx.createOscillator();
      fl.type = 'sawtooth';
      const flf = 132 * detuneRatio * (1 + septic * 0.35 + (Math.random() - 0.5) * 0.12);
      this._setAt(fl.frequency, flf, now + 0.018);
      this._expRamp(fl.frequency, flf * 0.58, now + 0.12);

      const flFilter = ctx.createBiquadFilter();
      flFilter.type = 'bandpass';
      if (flFilter.Q) flFilter.Q.value = 3.0;
      this._setAt(flFilter.frequency, 280 + septic * 320, now + 0.018);

      const flg = ctx.createGain();
      this._setAt(flg.gain, 0.0001, now + 0.014);
      this._linRamp(flg.gain, clamp(0.065 * septic * gainScale, 0.008, 0.11), now + 0.03);
      this._expRamp(flg.gain, 0.0001, now + 0.13);

      fl.connect(flFilter);
      flFilter.connect(flg);
      flg.connect(dest);
      fl.start(now + 0.014);
      this._safeStop(fl, now + 0.145);
    }

    // Tiny lowpass-filtered noise punch for muscular valve closure
    this._playNoiseBurst({
      buf: this._pinkBuf,
      filterType: 'lowpass',
      freqStart: (220 + septic * 190) * detuneRatio,
      freqEnd: 95 + septic * 60,
      q: 0.9 + septic * 1.4,
      gain: clamp((0.16 + septic * 0.06) * gainScale, 0.02, 0.3),
      attack: 0.004,
      dur: 0.055 + septic * 0.025,
      dest,
    });
  }

  _playDub(pan, gainScale, detuneRatio, infl = 0) {
    const ctx = this._ctx;
    const now = this._now();
    const dest = this._makePanDest(pan);
    const septic = infl > 0.15 ? clamp((infl - 0.15) / 0.85, 0, 1) : 0;
    const pitchJitter = septic > 0 ? (1 + septic * (0.08 + (Math.random() - 0.5) * 0.11)) : 1;

    // Tighter, brighter S2 valve snap (104 -> 56 Hz, ~0.65x gain of LUB)
    const osc = ctx.createOscillator();
    osc.type = septic > 0.25 ? 'triangle' : 'sine';
    const f0 = 104 * detuneRatio * pitchJitter;
    const f1 = 56 * detuneRatio * pitchJitter;
    this._setAt(osc.frequency, f0, now);
    this._expRamp(osc.frequency, f1, now + 0.105);

    const g = ctx.createGain();
    const peak = clamp(0.42 * 0.65 * gainScale, 0.03, 0.44);
    this._setAt(g.gain, 0.0001, now);
    this._linRamp(g.gain, peak, now + 0.005);
    this._expRamp(g.gain, 0.0001, now + 0.135);

    osc.connect(g);
    g.connect(dest);
    osc.start(now);
    this._safeStop(osc, now + 0.155);

    if (septic > 0) {
      this._playNoiseBurst({
        buf: this._noiseBuf,
        filterType: 'bandpass',
        freqStart: 420 + septic * 460,
        freqEnd: 220,
        q: 2.6,
        gain: clamp(0.055 * septic * gainScale, 0.006, 0.095),
        attack: 0.004,
        dur: 0.05,
        dest,
      });
    }

    this._playNoiseBurst({
      buf: this._pinkBuf,
      filterType: 'lowpass',
      freqStart: (360 + septic * 220) * detuneRatio,
      freqEnd: 150 + septic * 70,
      q: 1.1 + septic * 1.2,
      gain: clamp((0.09 + septic * 0.04) * gainScale, 0.015, 0.2),
      attack: 0.003,
      dur: 0.035 + septic * 0.018,
      dest,
    });
  }

  _startFlatline() {
    if (!this._ctx || this._disposed) return;
    this._stopFlatline();
    this._flatlineActive = true;

    const ctx = this._ctx;
    const now = this._now();

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    this._setAt(osc.frequency, 880, now);

    const harm = ctx.createOscillator();
    harm.type = 'sine';
    this._setAt(harm.frequency, 1760, now);

    const harmGain = ctx.createGain();
    harmGain.gain.value = 0.06;

    const g = ctx.createGain();
    this._setAt(g.gain, 0.0001, now);
    this._linRamp(g.gain, 0.16, now + 0.025);
    this._setAt(g.gain, 0.16, now + 2.05);
    this._expRamp(g.gain, 0.0001, now + 2.85);

    osc.connect(g);
    harm.connect(harmGain);
    harmGain.connect(g);
    g.connect(this._compressor);

    osc.start(now);
    harm.start(now);
    this._safeStop(osc, now + 2.95);
    this._safeStop(harm, now + 2.95);

    this._flatlineOsc = osc;
    this._flatlineHarm = harm;
    this._flatlineGain = g;
    this._flatlineHarmGain = harmGain;
  }

  _stopFlatline() {
    const wasActive = this._flatlineActive || this._flatlineOsc || this._flatlineHarm;
    this._flatlineActive = false;
    if (!wasActive) return;

    const now = this._now();
    if (this._flatlineGain) {
      this._safeCancel(this._flatlineGain.gain, now);
      this._setAt(this._flatlineGain.gain, 0, now);
    }
    this._safeStop(this._flatlineOsc, now + 0.01);
    this._safeStop(this._flatlineHarm, now + 0.01);
    this._safeDisconnect(this._flatlineOsc);
    this._safeDisconnect(this._flatlineHarm);
    this._safeDisconnect(this._flatlineHarmGain);
    this._safeDisconnect(this._flatlineGain);

    this._flatlineOsc = null;
    this._flatlineHarm = null;
    this._flatlineHarmGain = null;
    this._flatlineGain = null;
  }

  _playBloodDrip(intensity = 0.7) {
    const ctx = this._ctx;
    const now = this._now();
    const pan = (Math.random() * 2 - 1) * 0.55;
    const dest = this._makePanDest(pan);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const base = 420 + Math.random() * 240;
    this._setAt(osc.frequency, base, now);
    this._expRamp(osc.frequency, base * 2.05, now + 0.055);

    const g = ctx.createGain();
    const peak = 0.055 * intensity;
    this._setAt(g.gain, 0.0001, now);
    this._linRamp(g.gain, peak, now + 0.006);
    this._expRamp(g.gain, 0.0001, now + 0.075);

    osc.connect(g);
    g.connect(dest);
    osc.start(now);
    this._safeStop(osc, now + 0.09);
  }

  _playClotSeal() {
    if (!this._rateOk('clotSeal', 70)) return;
    const ctx = this._ctx;
    const now = this._now();

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    this._setAt(osc.frequency, 210, now);
    this._expRamp(osc.frequency, 360, now + 0.075);

    const g = ctx.createGain();
    this._setAt(g.gain, 0.0001, now);
    this._linRamp(g.gain, 0.14, now + 0.008);
    this._expRamp(g.gain, 0.0001, now + 0.13);

    osc.connect(g);
    g.connect(this._compressor);
    osc.start(now);
    this._safeStop(osc, now + 0.15);
  }

  _playPhagocyteKill() {
    if (!this._rateOk('bacKill', 90)) return;
    const ctx = this._ctx;
    const now = this._now();
    const pan = (Math.random() * 2 - 1) * 0.45;
    const dest = this._makePanDest(pan);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    this._setAt(osc.frequency, 520 + Math.random() * 80, now);
    this._expRamp(osc.frequency, 880, now + 0.032);
    this._expRamp(osc.frequency, 660, now + 0.08);

    const g = ctx.createGain();
    this._setAt(g.gain, 0.0001, now);
    this._linRamp(g.gain, 0.1, now + 0.005);
    this._expRamp(g.gain, 0.0001, now + 0.095);

    osc.connect(g);
    g.connect(dest);
    osc.start(now);
    this._safeStop(osc, now + 0.11);
  }

  _playLobeDeathGroan() {
    if (!this._rateOk('lobeDeath', 160)) return;
    const ctx = this._ctx;
    const now = this._now();

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    if (filter.Q) filter.Q.value = 3.2;
    this._setAt(filter.frequency, 310, now);
    this._expRamp(filter.frequency, 95, now + 0.78);
    filter.connect(this._compressor);

    const g = ctx.createGain();
    this._setAt(g.gain, 0.0001, now);
    this._linRamp(g.gain, 0.24, now + 0.04);
    this._expRamp(g.gain, 0.0001, now + 0.85);
    g.connect(filter);

    const freqs = [
      [114, 43],
      [119, 40],
    ];
    for (let i = 0; i < freqs.length; i++) {
      const osc = ctx.createOscillator();
      osc.type = i === 0 ? 'sawtooth' : 'triangle';
      this._setAt(osc.frequency, freqs[i][0], now);
      this._expRamp(osc.frequency, freqs[i][1], now + 0.8);
      osc.connect(g);
      osc.start(now);
      this._safeStop(osc, now + 0.88);
    }

    this._playNoiseBurst({
      buf: this._pinkBuf,
      filterType: 'lowpass',
      freqStart: 220,
      freqEnd: 70,
      q: 1.0,
      gain: 0.22,
      attack: 0.02,
      dur: 0.45,
      dest: this._compressor,
    });
  }

  // ── Direct Tool SFX (stereo-panned from worldX) ───────────────────────────

  playCut(intensity = 1, worldX = 640) {
    if (!this._canPlay() || !this._rateOk('cut', 75)) return;
    const ctx = this._ctx;
    const now = this._now();
    const k = clamp(Number.isFinite(intensity) ? intensity : 1, 0.25, 1.8);
    const dest = this._makePanDest(panFromWorldX(worldX));

    // Wet flesh slice burst
    this._playNoiseBurst({
      buf: this._noiseBuf,
      filterType: 'bandpass',
      freqStart: 1850,
      freqEnd: 560,
      q: 1.4,
      gain: clamp(0.24 * k, 0.06, 0.36),
      attack: 0.004,
      dur: 0.115,
      dest,
    });

    // Downward squelch sine
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    this._setAt(osc.frequency, 360 * (0.9 + Math.random() * 0.2), now);
    this._expRamp(osc.frequency, 84, now + 0.115);

    const g = ctx.createGain();
    this._setAt(g.gain, 0.0001, now);
    this._linRamp(g.gain, clamp(0.18 * k, 0.05, 0.28), now + 0.006);
    this._expRamp(g.gain, 0.0001, now + 0.13);

    osc.connect(g);
    g.connect(dest);
    osc.start(now);
    this._safeStop(osc, now + 0.15);
  }

  playInfect(worldX = 640) {
    if (!this._canPlay() || !this._rateOk('infect', 95)) return;
    const ctx = this._ctx;
    const now = this._now();
    const dest = this._makePanDest(panFromWorldX(worldX));

    // Viscous bubbling syringe squirt
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    this._setAt(osc.frequency, 260, now);
    this._expRamp(osc.frequency, 560, now + 0.05);
    this._expRamp(osc.frequency, 190, now + 0.16);

    const g = ctx.createGain();
    this._setAt(g.gain, 0.0001, now);
    this._linRamp(g.gain, 0.17, now + 0.01);
    this._expRamp(g.gain, 0.0001, now + 0.18);

    osc.connect(g);
    g.connect(dest);
    osc.start(now);
    this._safeStop(osc, now + 0.2);

    // Eerie high-Q bio-sizzle tail
    this._playNoiseBurst({
      buf: this._bubbleBuf,
      filterType: 'bandpass',
      freqStart: 1550,
      freqEnd: 780,
      q: 3.4,
      gain: 0.22,
      attack: 0.008,
      dur: 0.22,
      dest,
    });
  }

  playBlockedSkin(worldX = 640) {
    if (!this._canPlay() || !this._rateOk('blockedSkin', 120)) return;
    const ctx = this._ctx;
    const now = this._now();
    const dest = this._makePanDest(panFromWorldX(worldX));

    // Dull muted rubbery pop
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    this._setAt(osc.frequency, 195, now);
    this._expRamp(osc.frequency, 92, now + 0.06);

    const g = ctx.createGain();
    this._setAt(g.gain, 0.0001, now);
    this._linRamp(g.gain, 0.15, now + 0.004);
    this._expRamp(g.gain, 0.0001, now + 0.075);

    osc.connect(g);
    g.connect(dest);
    osc.start(now);
    this._safeStop(osc, now + 0.09);

    this._playNoiseBurst({
      buf: this._pinkBuf,
      filterType: 'lowpass',
      freqStart: 420,
      freqEnd: 180,
      q: 0.8,
      gain: 0.08,
      attack: 0.003,
      dur: 0.045,
      dest,
    });
  }

  playBreath(pinched = false, worldX = 640) {
    if (!this._canPlay()) return;
    const ctx = this._ctx;
    const now = this._now();
    const dest = this._makePanDest(panFromWorldX(worldX));

    if (pinched) {
      // Crisp muted clamp click
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      this._setAt(osc.frequency, 1180, now);
      this._expRamp(osc.frequency, 360, now + 0.038);

      const g = ctx.createGain();
      this._setAt(g.gain, 0.0001, now);
      this._linRamp(g.gain, 0.13, now + 0.003);
      this._expRamp(g.gain, 0.0001, now + 0.048);

      osc.connect(g);
      g.connect(dest);
      osc.start(now);
      this._safeStop(osc, now + 0.06);

      this._playNoiseBurst({
        buf: this._noiseBuf,
        filterType: 'bandpass',
        freqStart: 980,
        freqEnd: 520,
        q: 2.0,
        gain: 0.09,
        attack: 0.002,
        dur: 0.035,
        dest,
      });
      return;
    }

    // Airy filtered inhale whoosh
    this._playNoiseBurst({
      buf: this._pinkBuf,
      filterType: 'bandpass',
      freqStart: 320,
      freqEnd: 1220,
      q: 0.9,
      gain: 0.24,
      attack: 0.12,
      dur: 0.44,
      dest,
    });
  }

  playSurge(worldX = 640) {
    if (!this._canPlay()) return;
    const ctx = this._ctx;
    const now = this._now();
    const dest = this._makePanDest(panFromWorldX(worldX));

    // Rising cellular shimmer chord
    const ratios = [220, 330, 495];
    for (let i = 0; i < ratios.length; i++) {
      const osc = ctx.createOscillator();
      osc.type = i === 0 ? 'sine' : 'triangle';
      this._setAt(osc.frequency, ratios[i], now);
      this._expRamp(osc.frequency, ratios[i] * 1.48, now + 0.56);

      const g = ctx.createGain();
      const peak = i === 0 ? 0.12 : 0.065;
      this._setAt(g.gain, 0.0001, now);
      this._linRamp(g.gain, peak, now + 0.12);
      this._expRamp(g.gain, 0.0001, now + 0.62);

      osc.connect(g);
      g.connect(dest);
      osc.start(now);
      this._safeStop(osc, now + 0.66);
    }

    // Swept airy rush
    this._playNoiseBurst({
      buf: this._pinkBuf,
      filterType: 'bandpass',
      freqStart: 380,
      freqEnd: 2400,
      q: 1.3,
      gain: 0.18,
      attack: 0.09,
      dur: 0.58,
      dest,
    });
  }

  playGraft(worldX = 640) {
    if (!this._canPlay()) return;
    const ctx = this._ctx;
    const now = this._now();
    const dest = this._makePanDest(panFromWorldX(worldX));

    // Phase 1 (0.00-0.26s): Wet SLURP — sweeping resonant bandpass bubble noise + rising gulp
    this._playNoiseBurst({
      buf: this._bubbleBuf,
      filterType: 'bandpass',
      freqStart: 220,
      freqEnd: 1380,
      q: 2.8,
      gain: 0.25,
      attack: 0.025,
      dur: 0.26,
      dest,
    });

    const slurpOsc = ctx.createOscillator();
    slurpOsc.type = 'sine';
    this._setAt(slurpOsc.frequency, 135, now);
    this._expRamp(slurpOsc.frequency, 420, now + 0.19);
    this._expRamp(slurpOsc.frequency, 260, now + 0.25);
    const slurpGain = ctx.createGain();
    this._setAt(slurpGain.gain, 0.0001, now);
    this._linRamp(slurpGain.gain, 0.19, now + 0.055);
    this._expRamp(slurpGain.gain, 0.0001, now + 0.26);
    slurpOsc.connect(slurpGain);
    slurpGain.connect(dest);
    slurpOsc.start(now);
    this._safeStop(slurpOsc, now + 0.28);

    // Phase 2 (0.19-0.42s): Viscous SQUELCH — descending wet suction noise + liquid gulp
    const tSquelch = now + 0.19;
    const sqBuf = this._bubbleBuf || this._noiseBuf;
    if (sqBuf) {
      const sqSrc = ctx.createBufferSource();
      sqSrc.buffer = sqBuf;
      const sqFilter = ctx.createBiquadFilter();
      sqFilter.type = 'bandpass';
      if (sqFilter.Q) sqFilter.Q.value = 2.1;
      this._setAt(sqFilter.frequency, 1250, tSquelch);
      this._expRamp(sqFilter.frequency, 290, tSquelch + 0.23);
      const sqGain = ctx.createGain();
      this._setAt(sqGain.gain, 0.0001, tSquelch);
      this._linRamp(sqGain.gain, 0.24, tSquelch + 0.025);
      this._expRamp(sqGain.gain, 0.0001, tSquelch + 0.23);
      sqSrc.connect(sqFilter);
      sqFilter.connect(sqGain);
      sqGain.connect(dest);
      const maxOff = Math.max(0, (sqBuf.duration || 2.0) - 0.28);
      try {
        sqSrc.start(tSquelch, Math.random() * maxOff, 0.25);
      } catch (_err) {
        sqSrc.start(tSquelch);
      }
      this._safeStop(sqSrc, tSquelch + 0.26);
    }

    const gulpOsc = ctx.createOscillator();
    gulpOsc.type = 'triangle';
    this._setAt(gulpOsc.frequency, 290, tSquelch);
    this._expRamp(gulpOsc.frequency, 88, tSquelch + 0.21);
    const gulpGain = ctx.createGain();
    this._setAt(gulpGain.gain, 0.0001, tSquelch);
    this._linRamp(gulpGain.gain, 0.18, tSquelch + 0.02);
    this._expRamp(gulpGain.gain, 0.0001, tSquelch + 0.22);
    gulpOsc.connect(gulpGain);
    gulpGain.connect(dest);
    gulpOsc.start(tSquelch);
    this._safeStop(gulpOsc, tSquelch + 0.24);

    // Phase 3 (0.38s, 0.47s, 0.57s): 3 staggered wet bubble POPS (finishes ~0.64s)
    const pops = [
      [0.38, 340, 780, 0.14, 0.06],
      [0.47, 490, 1080, 0.125, 0.055],
      [0.57, 410, 940, 0.15, 0.068],
    ];
    for (let i = 0; i < pops.length; i++) {
      const [delay, f0, f1, peak, dur] = pops[i];
      const tp = now + delay;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      this._setAt(osc.frequency, f0, tp);
      this._expRamp(osc.frequency, f1, tp + dur * 0.85);
      const g = ctx.createGain();
      this._setAt(g.gain, 0.0001, tp);
      this._linRamp(g.gain, peak, tp + 0.005);
      this._expRamp(g.gain, 0.0001, tp + dur);
      osc.connect(g);
      g.connect(dest);
      osc.start(tp);
      this._safeStop(osc, tp + dur + 0.02);
    }
  }

  playSeverCube(worldX = 640) {
    if (!this._canPlay()) return;
    const ctx = this._ctx;
    const now = this._now();
    const dest = this._makePanDest(panFromWorldX(worldX));

    // Visceral wet tear
    this._playNoiseBurst({
      buf: this._noiseBuf,
      filterType: 'bandpass',
      freqStart: 960,
      freqEnd: 240,
      q: 1.2,
      gain: 0.3,
      attack: 0.008,
      dur: 0.24,
      dest,
    });

    // Hollow thump
    const thump = ctx.createOscillator();
    thump.type = 'sine';
    this._setAt(thump.frequency, 148, now);
    this._expRamp(thump.frequency, 38, now + 0.22);

    const tg = ctx.createGain();
    this._setAt(tg.gain, 0.0001, now);
    this._linRamp(tg.gain, 0.34, now + 0.007);
    this._expRamp(tg.gain, 0.0001, now + 0.28);

    thump.connect(tg);
    tg.connect(dest);
    thump.start(now);
    this._safeStop(thump, now + 0.31);

    // Wet tearing squelch tail
    const sq = ctx.createOscillator();
    sq.type = 'triangle';
    this._setAt(sq.frequency, 310, now);
    this._expRamp(sq.frequency, 72, now + 0.19);

    const sg = ctx.createGain();
    this._setAt(sg.gain, 0.0001, now);
    this._linRamp(sg.gain, 0.14, now + 0.015);
    this._expRamp(sg.gain, 0.0001, now + 0.21);

    sq.connect(sg);
    sg.connect(dest);
    sq.start(now);
    this._safeStop(sq, now + 0.24);
  }

  playDefib(worldX = 640) {
    if (!this._canPlay() || !this._rateOk('defib', 180)) return;
    const ctx = this._ctx;
    const now = this._now();
    const dest = this._makePanDest(panFromWorldX(worldX));
    const tDischarge = now + 0.085;

    // 1. Crisp brief high-pitched capacitor charge whine
    const whine = ctx.createOscillator();
    whine.type = 'sine';
    this._setAt(whine.frequency, 1520, now);
    this._expRamp(whine.frequency, 3680, tDischarge);

    const wg = ctx.createGain();
    this._setAt(wg.gain, 0.0001, now);
    this._linRamp(wg.gain, 0.095, now + 0.018);
    this._linRamp(wg.gain, 0.13, tDischarge - 0.004);
    this._expRamp(wg.gain, 0.0001, tDischarge + 0.012);

    whine.connect(wg);
    wg.connect(dest);
    whine.start(now);
    this._safeStop(whine, tDischarge + 0.02);

    // 2. Visceral low electric THUMP
    const thump = ctx.createOscillator();
    thump.type = 'sine';
    this._setAt(thump.frequency, 146, tDischarge);
    this._expRamp(thump.frequency, 34, tDischarge + 0.22);

    const tg = ctx.createGain();
    this._setAt(tg.gain, 0.0001, tDischarge - 0.002);
    this._linRamp(tg.gain, 0.44, tDischarge + 0.006);
    this._expRamp(tg.gain, 0.0001, tDischarge + 0.27);

    thump.connect(tg);
    tg.connect(dest);
    thump.start(tDischarge - 0.002);
    this._safeStop(thump, tDischarge + 0.29);

    // 3. Crackling white-noise electric ZAP
    if (this._noiseBuf) {
      const zap = ctx.createBufferSource();
      zap.buffer = this._noiseBuf;
      const zapFilter = ctx.createBiquadFilter();
      zapFilter.type = 'bandpass';
      if (zapFilter.Q) zapFilter.Q.value = 1.65;
      this._setAt(zapFilter.frequency, 3400, tDischarge);
      this._expRamp(zapFilter.frequency, 880, tDischarge + 0.18);

      const zg = ctx.createGain();
      this._setAt(zg.gain, 0.0001, tDischarge - 0.001);
      this._linRamp(zg.gain, 0.34, tDischarge + 0.004);
      this._expRamp(zg.gain, 0.06, tDischarge + 0.055);
      this._linRamp(zg.gain, 0.22, tDischarge + 0.075);
      this._expRamp(zg.gain, 0.0001, tDischarge + 0.21);

      zap.connect(zapFilter);
      zapFilter.connect(zg);
      zg.connect(dest);
      const maxOff = Math.max(0, (this._noiseBuf.duration || 2.0) - 0.25);
      const startOff = Math.random() * maxOff;
      try {
        zap.start(tDischarge - 0.001, startOff, 0.23);
      } catch (_err) {
        zap.start(tDischarge);
      }
      this._safeStop(zap, tDischarge + 0.24);
    }
  }

  playCauterize(worldX = 640) {
    if (!this._canPlay() || !this._rateOk('cauterize', 90)) return;
    const dest = this._makePanDest(panFromWorldX(worldX));

    // Sizzling hot metallic hiss: high-pass layer
    this._playNoiseBurst({
      buf: this._noiseBuf,
      filterType: 'highpass',
      freqStart: 2250,
      freqEnd: 3500,
      q: 0.85,
      gain: 0.21,
      attack: 0.008,
      dur: 0.145,
      dest,
    });

    // Resonant bandpass metallic sear layer
    this._playNoiseBurst({
      buf: this._noiseBuf,
      filterType: 'bandpass',
      freqStart: 1750 + Math.random() * 280,
      freqEnd: 2650,
      q: 3.1,
      gain: 0.16,
      attack: 0.006,
      dur: 0.16,
      dest,
    });
  }

  // ── Procedural Formant Vocal Synthesis (Screams & Crying Sobs) ────────────

  _playFormantVoice({
    pan = 0,
    f0Start = 320,
    f0Mid = 440,
    f0End = 240,
    dur = 0.45,
    formantsStart = [760, 1520, 2750],
    formantsEnd = [540, 1180, 2400],
    gain = 0.22,
    rasp = 0.5,
    vibratoHz = 6.5,
    vibratoDepth = 18,
    breathy = 0.28,
    tremoloHz = 0,
    tremoloDepth = 0,
  }) {
    const ctx = this._ctx;
    if (!ctx) return;
    const now = this._now();
    const dest = this._makePanDest(pan);

    // Master vocal amplitude envelope (with optional crying hitch tremolo)
    const env = ctx.createGain();
    this._setAt(env.gain, 0.0001, now);
    this._linRamp(env.gain, gain, now + Math.min(0.038, dur * 0.14));
    this._linRamp(env.gain, gain * 0.72, now + dur * 0.62);
    this._expRamp(env.gain, 0.0001, now + dur);

    if (tremoloHz > 0.5 && tremoloDepth > 0.01) {
      const tremGain = ctx.createGain();
      this._setAt(tremGain.gain, 1.0 - tremoloDepth * 0.45, now);
      const tremOsc = ctx.createOscillator();
      tremOsc.type = 'sine';
      this._setAt(tremOsc.frequency, tremoloHz, now);
      const tremAmt = ctx.createGain();
      this._setAt(tremAmt.gain, tremoloDepth * 0.45, now);
      tremOsc.connect(tremAmt);
      tremAmt.connect(tremGain.gain);
      env.connect(tremGain);
      tremGain.connect(dest);
      tremOsc.start(now);
      this._safeStop(tremOsc, now + dur + 0.04);
    } else {
      env.connect(dest);
    }

    // Glottal excitation bus (soft-clipped when WaveShaperNode is available)
    const glotBus = ctx.createGain();
    this._setAt(glotBus.gain, 0.85, now);
    let sourceOut = glotBus;
    if (typeof ctx.createWaveShaper === 'function') {
      if (!this._vocalDriveCurve) {
        this._vocalDriveCurve = makeVocalDriveCurve(256);
      }
      const shaper = ctx.createWaveShaper();
      shaper.curve = this._vocalDriveCurve;
      shaper.oversample = 'none';
      glotBus.connect(shaper);
      sourceOut = shaper;
    }

    // Three parallel vocal tract formant bandpass resonators (F1, F2, F3)
    const fGains = [0.68, 0.44, 0.24];
    const fQs = [5.4, 7.2, 8.8];
    for (let i = 0; i < 3; i++) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      if (bp.Q) bp.Q.value = fQs[i];
      this._setAt(bp.frequency, formantsStart[i], now);
      this._expRamp(bp.frequency, Math.max(120, formantsEnd[i]), now + dur);

      const fg = ctx.createGain();
      this._setAt(fg.gain, fGains[i], now);
      sourceOut.connect(bp);
      bp.connect(fg);
      fg.connect(env);
    }

    // Vibrato / vocal cord pitch jitter LFO
    const vibOsc = ctx.createOscillator();
    vibOsc.type = 'sine';
    this._setAt(vibOsc.frequency, vibratoHz, now);
    const vibGain = ctx.createGain();
    this._setAt(vibGain.gain, vibratoDepth, now);
    vibOsc.connect(vibGain);
    vibOsc.start(now);
    this._safeStop(vibOsc, now + dur + 0.04);

    // Dual detuned sawtooth vocal folds + sub-octave vocal-fry rasp
    const detunes = [1.0, 1.0085];
    for (let i = 0; i < detunes.length; i++) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      const mul = detunes[i];
      this._setAt(osc.frequency, Math.max(60, f0Start * mul), now);
      this._expRamp(osc.frequency, Math.max(60, f0Mid * mul), now + dur * 0.14);
      this._expRamp(osc.frequency, Math.max(55, f0End * mul), now + dur);
      vibGain.connect(osc.frequency);
      const og = ctx.createGain();
      this._setAt(og.gain, 0.34, now);
      osc.connect(og);
      og.connect(glotBus);
      osc.start(now);
      this._safeStop(osc, now + dur + 0.04);
    }

    if (rasp > 0.05) {
      const sub = ctx.createOscillator();
      sub.type = 'triangle';
      this._setAt(sub.frequency, Math.max(40, f0Start * 0.5), now);
      this._expRamp(sub.frequency, Math.max(40, f0Mid * 0.5), now + dur * 0.16);
      this._expRamp(sub.frequency, Math.max(36, f0End * 0.5), now + dur);
      const sg = ctx.createGain();
      this._setAt(sg.gain, clamp(rasp * 0.28, 0.02, 0.28), now);
      sub.connect(sg);
      sg.connect(glotBus);
      sub.start(now);
      this._safeStop(sub, now + dur + 0.04);
    }

    // Aspiration / breathy throat turbulence
    if (breathy > 0.02 && this._pinkBuf && typeof ctx.createBufferSource === 'function') {
      const nSrc = ctx.createBufferSource();
      nSrc.buffer = this._pinkBuf;
      nSrc.loop = true;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      this._setAt(hp.frequency, 720, now);
      const ng = ctx.createGain();
      this._setAt(ng.gain, clamp(breathy * 0.42, 0.01, 0.32), now);
      nSrc.connect(hp);
      hp.connect(ng);
      ng.connect(glotBus);
      nSrc.start(now);
      this._safeStop(nSrc, now + dur + 0.04);
    }
  }

  playScream(intensity = 1, worldX = 640, pitch = 1.0) {
    if (!this._canPlay()) return;
    this._playParamScream({ worldX, intensity, pitch, rasp: 0.65, muffle: 0, gainMul: 1, dur: 0.48, vib: 18 });
  }

  _playParamScream({ worldX = 640, intensity = 1, pitch = 1, rasp = 0.6, muffle = 0, gainMul = 1, dur = 0.46, vib = 18 }) {
    if (!this._rateOk('scream', 220)) return;
    const k = clamp(Number.isFinite(intensity) ? intensity : 1, 0.25, 1.5);
    const vp = clamp(Number.isFinite(pitch) ? pitch : 1, 0.4, 2.4);
    const muf = clamp(Number.isFinite(muffle) ? muffle : 0, 0, 1);
    const mScale = 1 - muf * 0.36;
    const jitter = 0.95 + Math.random() * 0.10;
    const base = (310 + k * 145) * vp * jitter;
    const effDur = clamp(dur * (0.88 + Math.random() * 0.22), 0.18, 1.2);

    this._playFormantVoice({
      pan: panFromWorldX(worldX),
      f0Start: base * 0.88,
      f0Mid: base * 1.24,
      f0End: base * 0.66,
      dur: effDur,
      formantsStart: [820 * mScale * (0.95 + Math.min(0.25, vp * 0.05)), 1580 * mScale, 2850 * mScale],
      formantsEnd: [700 * mScale, 1280 * mScale, 2520 * mScale],
      gain: clamp((0.18 + k * 0.14) * gainMul * (1 - muf * 0.30), 0.05, 0.42),
      rasp: clamp(rasp * (0.75 + k * 0.25), 0.1, 0.95),
      vibratoHz: Math.max(4, vib * (0.9 + Math.random() * 0.22)),
      vibratoDepth: 14 + k * 14,
      breathy: 0.32 + muf * 0.15,
    });
  }

  _playParamCry({ worldX = 640, intensity = 0.6, pitch = 1, rasp = 0.35, muffle = 0, gainMul = 1, dur = 0.54, vib = 6.8, trem = 10.2 }) {
    const ctx = this._ctx;
    if (!ctx || !this._rateOk('crySob', 720)) return;
    const k = clamp(Number.isFinite(intensity) ? intensity : 0.6, 0.2, 1.4);
    const vp = clamp(Number.isFinite(pitch) ? pitch : 1, 0.4, 2.4);
    const muf = clamp(Number.isFinite(muffle) ? muffle : 0, 0, 1);
    const jitter = 0.94 + Math.random() * 0.12;
    const f0 = (265 + k * 105) * vp * jitter;
    const effDur = clamp(dur * (0.9 + Math.random() * 0.2), 0.24, 1.3);
    const mScale = 1 - muf * 0.38;
    const pan = panFromWorldX(worldX);

    this._playFormantVoice({
      pan,
      f0Start: f0 * 0.96,
      f0Mid: f0 * 1.12,
      f0End: f0 * 0.58,
      dur: effDur,
      formantsStart: [700 * mScale, 1540 * mScale, 2680 * mScale],
      formantsEnd: [420 * mScale, 920 * mScale, 2240 * mScale],
      gain: clamp((0.11 + k * 0.12) * gainMul * (1 - muf * 0.35), 0.04, 0.34),
      rasp: clamp(rasp, 0.08, 0.9),
      vibratoHz: Math.max(2, vib * (0.9 + Math.random() * 0.2)),
      vibratoDepth: 11 + k * 8,
      breathy: 0.42,
      tremoloHz: Math.max(0, trem * (0.9 + Math.random() * 0.2)),
      tremoloDepth: trem > 0.5 ? clamp(0.40 + k * 0.25, 0.2, 0.78) : 0,
    });

    // Soft shaky sniffle / wet inhale right after the sob
    const sniffDest = this._makePanDest(pan);
    const sniffDelay = Math.min(effDur * 0.85, 0.52);
    const sniffNow = this._now() + sniffDelay;
    if (this._pinkBuf && typeof ctx.createBufferSource === 'function') {
      const sSrc = ctx.createBufferSource();
      sSrc.buffer = this._pinkBuf;
      sSrc.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      if (bp.Q) bp.Q.value = 2.6;
      this._setAt(bp.frequency, 840 * mScale, sniffNow);
      this._expRamp(bp.frequency, 2250 * mScale, sniffNow + 0.16);
      const sg = ctx.createGain();
      this._setAt(sg.gain, 0.0001, sniffNow);
      this._linRamp(sg.gain, clamp(0.075 * k * gainMul * (1 - muf * 0.35), 0.01, 0.16), sniffNow + 0.045);
      this._expRamp(sg.gain, 0.0001, sniffNow + 0.18);
      sSrc.connect(bp);
      bp.connect(sg);
      sg.connect(sniffDest);
      sSrc.start(sniffNow);
      this._safeStop(sSrc, sniffNow + 0.20);
    }
  }

  _playParamWhimper({ worldX = 640, intensity = 0.55, pitch = 0.92, rasp = 0.25, muffle = 0.2, gainMul = 1, dur = 0.38, vib = 7.5, trem = 8.2 }) {
    if (!this._rateOk('whimper', 680)) return;
    const k = clamp(Number.isFinite(intensity) ? intensity : 0.55, 0.15, 1.2);
    const vp = clamp(Number.isFinite(pitch) ? pitch : 0.92, 0.4, 2.2);
    const muf = clamp(Number.isFinite(muffle) ? muffle : 0.2, 0, 1);
    const mScale = 1 - muf * 0.42;
    const f0 = (230 + k * 85) * vp;

    this._playFormantVoice({
      pan: panFromWorldX(worldX),
      f0Start: f0 * 1.04,
      f0Mid: f0 * 0.96,
      f0End: f0 * 0.72,
      dur: clamp(dur, 0.2, 0.9),
      formantsStart: [520 * mScale, 1180 * mScale, 2320 * mScale],
      formantsEnd: [360 * mScale, 820 * mScale, 1980 * mScale],
      gain: clamp((0.08 + k * 0.09) * gainMul * (1 - muf * 0.32), 0.03, 0.24),
      rasp: clamp(rasp * 0.65, 0.05, 0.65),
      vibratoHz: Math.max(2, vib),
      vibratoDepth: 8 + k * 7,
      breathy: 0.52,
      tremoloHz: Math.max(0, trem),
      tremoloDepth: trem > 0.5 ? 0.36 : 0,
    });
  }

  _playParamGasp({ worldX = 640, intensity = 0.85, pitch = 1.0, muffle = 0.0, gainMul = 1, dur = 0.24 }) {
    const ctx = this._ctx;
    if (!ctx || !this._rateOk('gasp', 360)) return;
    const k = clamp(Number.isFinite(intensity) ? intensity : 0.85, 0.2, 1.4);
    const vp = clamp(Number.isFinite(pitch) ? pitch : 1.0, 0.5, 2.0);
    const muf = clamp(Number.isFinite(muffle) ? muffle : 0.0, 0, 1);
    const mScale = 1 - muf * 0.35;
    const dest = this._makePanDest(panFromWorldX(worldX));
    const now = this._now();
    const effDur = clamp(dur, 0.14, 0.55);

    if (this._pinkBuf && typeof ctx.createBufferSource === 'function') {
      const src = ctx.createBufferSource();
      src.buffer = this._pinkBuf;
      src.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      if (bp.Q) bp.Q.value = 1.8;
      this._setAt(bp.frequency, 720 * vp * mScale, now);
      this._expRamp(bp.frequency, 2150 * vp * mScale, now + effDur * 0.72);
      const g = ctx.createGain();
      this._setAt(g.gain, 0.0001, now);
      this._linRamp(g.gain, clamp(0.18 * k * gainMul, 0.03, 0.32), now + 0.045);
      this._expRamp(g.gain, 0.0001, now + effDur);
      src.connect(bp);
      bp.connect(g);
      g.connect(dest);
      src.start(now);
      this._safeStop(src, now + effDur + 0.03);
    }
  }

  _playParamGroan({ worldX = 640, intensity = 0.65, pitch = 0.8, rasp = 0.5, muffle = 0.1, gainMul = 1, dur = 0.64, vib = 4.5, trem = 5.5 }) {
    if (!this._rateOk('groan', 900)) return;
    const k = clamp(Number.isFinite(intensity) ? intensity : 0.65, 0.2, 1.3);
    const vp = clamp(Number.isFinite(pitch) ? pitch : 0.8, 0.4, 1.8);
    const muf = clamp(Number.isFinite(muffle) ? muffle : 0.1, 0, 1);
    const mScale = 1 - muf * 0.34;
    const f0 = (145 + k * 48) * vp;

    this._playFormantVoice({
      pan: panFromWorldX(worldX),
      f0Start: f0 * 1.05,
      f0Mid: f0 * 0.92,
      f0End: f0 * 0.68,
      dur: clamp(dur, 0.32, 1.35),
      formantsStart: [480 * mScale, 1020 * mScale, 2150 * mScale],
      formantsEnd: [320 * mScale, 760 * mScale, 1850 * mScale],
      gain: clamp((0.10 + k * 0.10) * gainMul * (1 - muf * 0.28), 0.04, 0.28),
      rasp: clamp(Math.max(0.45, rasp), 0.2, 0.95),
      vibratoHz: Math.max(2, vib),
      vibratoDepth: 6 + k * 6,
      breathy: 0.38,
      tremoloHz: Math.max(0, trem),
      tremoloDepth: trem > 0.5 ? 0.28 : 0,
    });
  }

  playArtifact(worldX = 720) {
    if (!this._canPlay() || !this._rateOk('artifact', 180)) return;
    const ctx = this._ctx;
    const now = this._now();
    const dest = this._makePanDest(panFromWorldX(worldX));
    const notes = [523.25, 659.25, 783.99, 1046.5];
    for (let i = 0; i < notes.length; i++) {
      const t0 = now + i * 0.055;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      this._setAt(osc.frequency, notes[i], t0);
      const g = ctx.createGain();
      this._setAt(g.gain, 0.0001, t0);
      this._linRamp(g.gain, 0.14 - i * 0.015, t0 + 0.018);
      this._expRamp(g.gain, 0.0001, t0 + 0.34);
      osc.connect(g);
      g.connect(dest);
      osc.start(t0);
      this._safeStop(osc, t0 + 0.38);
    }
  }

  playVictory() {
    if (!this._canPlay() || !this._rateOk('victory', 800)) return;
    const ctx = this._ctx;
    const now = this._now();
    const dest = this._makePanDest(0);
    const chord = [261.63, 329.63, 392.0, 523.25, 659.25];
    for (let i = 0; i < chord.length; i++) {
      const t0 = now + i * 0.085;
      const osc = ctx.createOscillator();
      osc.type = i < 2 ? 'sine' : 'triangle';
      this._setAt(osc.frequency, chord[i], t0);
      const g = ctx.createGain();
      this._setAt(g.gain, 0.0001, t0);
      this._linRamp(g.gain, 0.12, t0 + 0.04);
      this._expRamp(g.gain, 0.0001, t0 + 1.15);
      osc.connect(g);
      g.connect(dest);
      osc.start(t0);
      this._safeStop(osc, t0 + 1.2);
    }
  }

  playCystPop(worldX = 720) {
    if (!this._canPlay() || !this._rateOk('cyst_pop', 220)) return;
    const ctx = this._ctx;
    const now = this._now();
    const dest = this._makePanDest(panFromWorldX(worldX));
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    this._setAt(osc.frequency, 220, now);
    this._expRamp(osc.frequency, 52, now + 0.19);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    this._setAt(lp.frequency, 1400, now);
    this._expRamp(lp.frequency, 260, now + 0.22);
    const g = ctx.createGain();
    this._setAt(g.gain, 0.0001, now);
    this._linRamp(g.gain, 0.24, now + 0.012);
    this._expRamp(g.gain, 0.0001, now + 0.24);
    osc.connect(lp);
    lp.connect(g);
    g.connect(dest);
    osc.start(now);
    this._safeStop(osc, now + 0.26);

    if (this._pinkBuf && typeof ctx.createBufferSource === 'function') {
      const src = ctx.createBufferSource();
      src.buffer = this._pinkBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      this._setAt(bp.frequency, 900, now);
      this._expRamp(bp.frequency, 320, now + 0.26);
      const ng = ctx.createGain();
      this._setAt(ng.gain, 0.22, now);
      this._expRamp(ng.gain, 0.0001, now + 0.28);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(dest);
      src.start(now);
      this._safeStop(src, now + 0.3);
    }
  }
}
