// Tornado 3D — Zero-import WASM client + WebGPU/WebGL2 + Rewind + Controls + Storm Audio

import {
  BODY_PACK_STRIDE,
  PARTICLE_STRIDE,
  VORTEX_OUT_LEN,
  SCOUR_MAX,
  TELEMETRY_LEN,
  PARAM_V_MAX,
  PARAM_MOVE_SPEED,
  PARAM_HEADING_DEG,
  PARAM_CORE_RADIUS,
  PARAM_SWIRL_RATIO,
  PARAM_UPDRAFT_SCALE,
  PARAM_SUB_VORTICES,
  PARAM_TIME_SCALE,
  PARAM_SWAY_AMP,
  PLAY_PAUSE,
  PLAY_FORWARD,
  PLAY_REWIND,
  EF_PRESETS,
  CAMERA_PRESETS,
} from './tornado_constants.js';
import { TornadoWebGPURenderer } from './tornado_webgpu.js';
import { TornadoWebGLRenderer } from './tornado_webgl.js';
import { createWasmEcsBridge, EcsWorldExplorer } from './ecs_explorer.js';

const DEFAULT_SEED = 0x544f524e41444fn;
const DEG2RAD = Math.PI / 180;
const FIXED_DT = 1 / 60;

// WebGPU NDC Z in [0, 1]
function mat4PerspectiveZO(fovRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovRad * 0.5);
  const nf = 1.0 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = far * nf;
  out[11] = -1;
  out[14] = far * near * nf;
  return out;
}

// WebGL2 NDC Z in [-1, 1]
function mat4PerspectiveNO(fovRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovRad * 0.5);
  const nf = 1.0 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

function mat4LookAt(eye, target, up) {
  let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
  let zl = Math.hypot(zx, zy, zz) || 1; zx /= zl; zy /= zl; zz /= zl;
  let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
  let xl = Math.hypot(xx, xy, xz) || 1; xx /= xl; xy /= xl; xz /= xl;
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1,
  ]);
}

function mat4Mul(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
    out[c * 4 + 0] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function mat4Invert(m) {
  const inv = new Float32Array(16);
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  det = 1.0 / det;

  inv[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  inv[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  inv[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  inv[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  inv[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  inv[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  inv[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  inv[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  inv[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  inv[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  inv[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  inv[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  inv[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  inv[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  inv[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  inv[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return inv;
}

function unprojectPoint(invVp, ndcX, ndcY, ndcZ) {
  const x = invVp[0] * ndcX + invVp[4] * ndcY + invVp[8] * ndcZ + invVp[12];
  const y = invVp[1] * ndcX + invVp[5] * ndcY + invVp[9] * ndcZ + invVp[13];
  const z = invVp[2] * ndcX + invVp[6] * ndcY + invVp[10] * ndcZ + invVp[14];
  const w = invVp[3] * ndcX + invVp[7] * ndcY + invVp[11] * ndcZ + invVp[15];
  if (Math.abs(w) < 1e-6) return null;
  return [x / w, y / w, z / w];
}

function projectPoint(vp, x, y, z, w, h) {
  const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
  const cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
  const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  if (cw <= 0.001) return null;
  const ndcX = cx / cw;
  const ndcY = cy / cw;
  if (ndcX < -1.1 || ndcX > 1.1 || ndcY < -1.1 || ndcY > 1.1) return null;
  return [(ndcX * 0.5 + 0.5) * w, (0.5 - ndcY * 0.5) * h];
}

class TornadoWasm {
  static async load(url = '/tornado.wasm', efPreset = 4) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
    const bytes = await res.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const ex = instance.exports;
    if (ex.__wasm_call_ctors) ex.__wasm_call_ctors();
    return new TornadoWasm(ex, efPreset);
  }

  constructor(ex, efPreset) {
    this.ex = ex;
    this.mem = ex.memory;
    this.handle = ex.torn_init(DEFAULT_SEED, efPreset);
    if (!this.handle) throw new Error('torn_init failed');

    const cPtr = ex.blood_alloc(24, 16) >>> 0;
    ex.torn_counts(this.handle, cPtr, 6);
    const counts = Array.from(new Uint32Array(this.mem.buffer, cPtr, 6));
    ex.blood_free(cPtr, 24);

    this.nBodies = counts[0];
    this.nParticles = counts[1];
    this.nVortex = counts[2] || VORTEX_OUT_LEN;
    this.nScour = counts[3] || SCOUR_MAX;
    this.nTel = counts[4] || TELEMETRY_LEN;

    this.bodies = new Float32Array(this.nBodies * BODY_PACK_STRIDE);
    this.particles = new Float32Array(this.nParticles * PARTICLE_STRIDE);
    this.vortex = new Float32Array(this.nVortex);
    this.scour = new Float32Array(this.nScour * 3);
    this.telemetry = new Float32Array(this.nTel);

    const maxBytes = Math.max(
      this.bodies.byteLength,
      this.particles.byteLength,
      this.scour.byteLength,
      4096,
    );
    this.scratchPtr = ex.blood_alloc(maxBytes, 16) >>> 0;
    this.pullAll();
  }

  pullAll() {
    const ex = this.ex;
    const p = this.scratchPtr;
    const nb = ex.torn_read_bodies(this.handle, p, this.bodies.length);
    this.bodies.set(new Float32Array(this.mem.buffer, p, nb));
    const np = ex.torn_read_particles(this.handle, p, this.particles.length);
    this.particles.set(new Float32Array(this.mem.buffer, p, np));
    const nv = ex.torn_read_vortex(this.handle, p, this.vortex.length);
    this.vortex.set(new Float32Array(this.mem.buffer, p, nv));
    const ns = ex.torn_read_scour(this.handle, p, this.scour.length);
    this.scour.set(new Float32Array(this.mem.buffer, p, ns));
    const nt = ex.torn_read_telemetry(this.handle, p, this.telemetry.length);
    this.telemetry.set(new Float32Array(this.mem.buffer, p, nt));
  }

  step(dt) {
    this.ex.torn_step(this.handle, dt);
    this.pullAll();
  }

  reset(efPreset) {
    this.ex.torn_reset(this.handle, DEFAULT_SEED, efPreset);
    this.pullAll();
  }

  setParam(id, val) {
    this.ex.torn_set_param(this.handle, id, val);
  }

  setEfPreset(ef) {
    this.ex.torn_set_ef_preset(this.handle, ef);
    this.ex.torn_read_vortex(this.handle, this.scratchPtr, this.vortex.length);
    this.vortex.set(new Float32Array(this.mem.buffer, this.scratchPtr, this.vortex.length));
    this.ex.torn_read_telemetry(this.handle, this.scratchPtr, this.telemetry.length);
    this.telemetry.set(new Float32Array(this.mem.buffer, this.scratchPtr, this.telemetry.length));
  }

  setPlayback(mode) {
    this.ex.torn_set_playback(this.handle, mode);
    this.telemetry[11] = mode;
  }

  seekHistory(idx) {
    const ok = this.ex.torn_seek_history(this.handle, Math.max(0, Math.round(idx)));
    if (ok) this.pullAll();
    return Boolean(ok);
  }

  steerTarget(x, z) {
    this.ex.torn_steer_target(this.handle, x, z);
    this.vortex[24] = 1;
    this.vortex[25] = x;
    this.vortex[26] = z;
  }
}

class StormAudioEngine {
  constructor() {
    this.ctx = null;
    this.enabled = false;
    this.master = null;
    this.windGain = null;
    this.windFilter = null;
    this.rumbleGain = null;
    this.rumbleFilter = null;
  }

  _ensure() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      data[i] = last * 3.0;
    }

    const master = ctx.createGain();
    master.gain.value = 0.0;
    master.connect(ctx.destination);

    const rumbleSrc = ctx.createBufferSource();
    rumbleSrc.buffer = buf;
    rumbleSrc.loop = true;
    const rumbleFilter = ctx.createBiquadFilter();
    rumbleFilter.type = 'lowpass';
    rumbleFilter.frequency.value = 95;
    const rumbleGain = ctx.createGain();
    rumbleGain.gain.value = 0.42;
    rumbleSrc.connect(rumbleFilter).connect(rumbleGain).connect(master);
    rumbleSrc.start();

    const windSrc = ctx.createBufferSource();
    windSrc.buffer = buf;
    windSrc.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 340;
    windFilter.Q.value = 2.4;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.16;
    windSrc.connect(windFilter).connect(windGain).connect(master);
    windSrc.start();

    this.ctx = ctx;
    this.master = master;
    this.rumbleGain = rumbleGain;
    this.rumbleFilter = rumbleFilter;
    this.windGain = windGain;
    this.windFilter = windFilter;
  }

  setEnabled(on) {
    this.enabled = Boolean(on);
    if (this.enabled) {
      this._ensure();
      if (this.ctx?.state === 'suspended') this.ctx.resume().catch(() => {});
    }
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.enabled ? 0.35 : 0.0, this.ctx.currentTime, 0.08);
    }
  }

  update(vMax, distToCore, playbackMode) {
    if (!this.enabled || !this.ctx || !this.windFilter) return;
    const now = this.ctx.currentTime;
    const active = playbackMode === PLAY_PAUSE ? 0.15 : 1.0;
    const intensity = Math.min(1.4, Math.max(0.15, vMax / 80));
    const prox = Math.min(1.0, 75 / Math.max(20, distToCore));
    this.rumbleFilter.frequency.setTargetAtTime(65 + intensity * 65, now, 0.15);
    this.rumbleGain.gain.setTargetAtTime((0.28 + intensity * 0.42) * prox * active, now, 0.15);
    this.windFilter.frequency.setTargetAtTime(220 + intensity * 440, now, 0.15);
    this.windGain.gain.setTargetAtTime((0.08 + intensity * 0.25) * prox * active, now, 0.15);
  }

  triggerThunder() {
    if (!this.enabled || !this.ctx || !this.master) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(62, now);
    osc.frequency.exponentialRampToValueAtTime(24, now + 1.4);
    const flt = this.ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(160, now);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.32, now + 0.08);
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.8);
    osc.connect(flt).connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + 1.9);
  }
}

const $ = (id) => document.getElementById(id);

async function boot() {
  const canvas = $('tornado-canvas');
  const overlay = $('hud-overlay');
  const badge = $('renderer-badge');
  const params = new URLSearchParams(window.location.search);

  const rawEf = params.has('ef') ? Number.parseInt(params.get('ef'), 10) : 4;
  const initialEf = Number.isNaN(rawEf) ? 4 : Math.max(0, Math.min(5, rawEf));
  const camKey = CAMERA_PRESETS[params.get('cam')] ? params.get('cam') : 'aerial';
  const warmupSteps = Math.max(0, Math.min(1800, Number.parseInt(params.get('steps') ?? '0', 10) || 0));
  const rewindParam = params.has('rewind') ? Math.max(0, Number.parseInt(params.get('rewind'), 10) || 0) : null;

  let sim;
  let renderer;
  let backend = 'webgl2';
  let isWebGPU = false;

  try {
    sim = await TornadoWasm.load('/tornado.wasm', initialEf);
    if (warmupSteps > 0) {
      for (let i = 0; i < warmupSteps; i++) sim.ex.torn_step(sim.handle, FIXED_DT);
      sim.pullAll();
    }
    if (rewindParam !== null) {
      const target = Math.max(sim.telemetry[12], sim.telemetry[13] - rewindParam);
      sim.seekHistory(target);
      sim.setPlayback(PLAY_PAUSE);
    }

    try {
      const gpu = new TornadoWebGPURenderer(canvas);
      const ok = await gpu.init();
      if (ok) {
        renderer = gpu;
        backend = 'webgpu';
        isWebGPU = true;
      } else {
        gpu.destroy();
      }
    } catch {
      renderer = null;
    }

    if (!renderer) {
      const gl = new TornadoWebGLRenderer(canvas);
      const ok = await gl.init();
      if (!ok) throw new Error('Neither WebGPU nor WebGL2 could be initialized.');
      renderer = gl;
      backend = 'webgl2';
      isWebGPU = false;
    }

    badge.textContent = backend.toUpperCase();
    badge.className = `badge ${backend}`;
  } catch (err) {
    $('boot-err-msg').textContent = err?.message || String(err);
    $('boot-error').classList.add('show');
    badge.textContent = 'Error';
    return;
  }

  const audio = new StormAudioEngine();
  const initCam = CAMERA_PRESETS[camKey];
  const state = {
    camKey,
    camYaw: initCam.yaw,
    camPitch: initCam.pitch,
    camDist: initCam.dist,
    camTarget: initCam.target.slice(),
    followCore: initCam.followCore,
    ef: initialEf,
    playback: rewindParam !== null ? PLAY_PAUSE : PLAY_FORWARD,
    timeScale: 1.0,
    lightningOn: true,
    lightningVal: 0.0,
    nextFlashT: 6.5,
    steerMode: false,
    scrubbing: false,
    viewW: window.innerWidth,
    viewH: window.innerHeight,
    dpr: Math.min(window.devicePixelRatio || 1, 2),
    lastVp: null,
    lastInvVp: null,
    ecsExplorer: null,
  };

  function resize() {
    state.viewW = Math.max(1, window.innerWidth);
    state.viewH = Math.max(1, window.innerHeight);
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.round(state.viewW * state.dpr);
    const ph = Math.round(state.viewH * state.dpr);
    canvas.width = pw;
    canvas.height = ph;
    overlay.width = pw;
    overlay.height = ph;
    renderer.resize(pw, ph);
  }
  resize();
  window.addEventListener('resize', resize);

  // Sync sliders from live WASM telemetry/vortex
  const sliderIds = [
    ['rng-vmax', 'val-vmax', PARAM_V_MAX, (v) => `${Math.round(v)} m/s`, (t) => t[18]],
    ['rng-vt', 'val-vt', PARAM_MOVE_SPEED, (v) => `${v.toFixed(1)} m/s`, (t) => t[19]],
    ['rng-dir', 'val-dir', PARAM_HEADING_DEG, (v) => `${Math.round(v)}°`, (t) => ((t[20] % 360) + 360) % 360],
    ['rng-rc', 'val-rc', PARAM_CORE_RADIUS, (v) => `${v.toFixed(1)} m`, (t) => t[21]],
    ['rng-swirl', 'val-swirl', PARAM_SWIRL_RATIO, (v) => v.toFixed(2), (t) => t[22]],
    ['rng-updraft', 'val-updraft', PARAM_UPDRAFT_SCALE, (v) => `${v.toFixed(2)}×`, () => sim.vortex[22] || 1.0],
    ['rng-subs', 'val-subs', PARAM_SUB_VORTICES, (v) => `${Math.round(v)}`, (t) => t[23]],
    ['rng-sway', 'val-sway', PARAM_SWAY_AMP, (v) => v.toFixed(2), () => sim.vortex[27] ?? 1.0],
  ];

  function syncSlidersFromSim() {
    const tel = sim.telemetry;
    for (const [rngId, valId, , fmt, getter] of sliderIds) {
      const v = getter(tel);
      $(rngId).value = v;
      $(valId).textContent = fmt(v);
    }
    const efNow = Math.round(tel[4]);
    document.querySelectorAll('.ef-btn').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.ef) === efNow);
    });
    const efDef = EF_PRESETS[efNow] || EF_PRESETS[4];
    $('ef-desc').textContent = `${efDef.label} ${efDef.name} · ${efDef.desc}`;
  }

  for (const [rngId, valId, paramId, fmt] of sliderIds) {
    $(rngId).addEventListener('input', (e) => {
      const v = Number(e.target.value);
      $(valId).textContent = fmt(v);
      sim.setParam(paramId, v);
      if (paramId === PARAM_V_MAX) sim.telemetry[18] = v;
      if (paramId === PARAM_MOVE_SPEED) sim.telemetry[19] = v;
      if (paramId === PARAM_HEADING_DEG) sim.telemetry[20] = v;
      if (paramId === PARAM_CORE_RADIUS) sim.telemetry[21] = v;
      if (paramId === PARAM_SWIRL_RATIO) sim.telemetry[22] = v;
      if (paramId === PARAM_UPDRAFT_SCALE) sim.vortex[22] = v;
      if (paramId === PARAM_SUB_VORTICES) sim.telemetry[23] = v;
      if (paramId === PARAM_SWAY_AMP) sim.vortex[27] = v;
    });
  }

  // EF Preset Buttons
  const efGrid = $('ef-grid');
  for (const ef of EF_PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ef-btn${ef.id === initialEf ? ' active' : ''}`;
    btn.dataset.ef = String(ef.id);
    btn.innerHTML = `<strong>${ef.label}</strong><span>${ef.name}</span>`;
    btn.addEventListener('click', () => {
      state.ef = ef.id;
      sim.setEfPreset(ef.id);
      syncSlidersFromSim();
    });
    efGrid.appendChild(btn);
  }
  syncSlidersFromSim();

  // Camera Presets
  const camWrap = $('cam-presets');
  for (const [key, def] of Object.entries(CAMERA_PRESETS)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pill-btn${key === state.camKey ? ' active' : ''}`;
    btn.dataset.cam = key;
    btn.textContent = def.label;
    btn.addEventListener('click', () => {
      state.camKey = key;
      state.camYaw = def.yaw;
      state.camPitch = def.pitch;
      state.camDist = def.dist;
      state.camTarget = def.target.slice();
      state.followCore = def.followCore;
      camWrap.querySelectorAll('.pill-btn').forEach((b) => b.classList.toggle('active', b.dataset.cam === key));
    });
    camWrap.appendChild(btn);
  }

  // Playback & Rewind Transport
  function setPlaybackMode(mode) {
    state.playback = mode;
    sim.setPlayback(mode);
    $('btn-play').textContent = mode === PLAY_FORWARD ? 'Pause' : 'Play';
    $('btn-play').classList.toggle('active', mode === PLAY_FORWARD);
    $('btn-rewind').classList.toggle('active', mode === PLAY_REWIND);
  }
  setPlaybackMode(state.playback);

  $('btn-play').addEventListener('click', () => {
    setPlaybackMode(state.playback === PLAY_FORWARD ? PLAY_PAUSE : PLAY_FORWARD);
  });
  $('btn-rewind').addEventListener('click', () => {
    setPlaybackMode(state.playback === PLAY_REWIND ? PLAY_PAUSE : PLAY_REWIND);
  });
  $('btn-step-back').addEventListener('click', () => {
    setPlaybackMode(PLAY_PAUSE);
    sim.seekHistory(sim.telemetry[14] - 1);
  });
  $('btn-step-fwd').addEventListener('click', () => {
    setPlaybackMode(PLAY_PAUSE);
    sim.seekHistory(sim.telemetry[14] + 1);
  });
  $('btn-reset').addEventListener('click', () => {
    sim.reset(state.ef);
    syncSlidersFromSim();
    setPlaybackMode(PLAY_FORWARD);
  });

  document.querySelectorAll('.spd-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const s = Number(btn.dataset.speed);
      state.timeScale = s;
      sim.setParam(PARAM_TIME_SCALE, s);
      document.querySelectorAll('.spd-btn').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  const scrubber = $('timeline-scrubber');
  scrubber.addEventListener('pointerdown', () => { state.scrubbing = true; });
  window.addEventListener('pointerup', () => { state.scrubbing = false; });
  scrubber.addEventListener('input', (e) => {
    setPlaybackMode(PLAY_PAUSE);
    sim.seekHistory(Number(e.target.value));
    syncSlidersFromSim();
  });

  // Toggles
  $('chk-lightning').addEventListener('change', (e) => { state.lightningOn = e.target.checked; });
  $('btn-steer').addEventListener('click', () => {
    state.steerMode = !state.steerMode;
    $('btn-steer').classList.toggle('active', state.steerMode);
    canvas.style.cursor = state.steerMode ? 'crosshair' : 'grab';
  });
  $('btn-sound').addEventListener('click', () => {
    const next = !audio.enabled;
    audio.setEnabled(next);
    $('btn-sound').classList.toggle('active', next);
    $('btn-sound').textContent = next ? 'Sound On' : 'Sound';
  });

  // Collapse panel toggle
  $('btn-panel-toggle').addEventListener('click', () => {
    const closed = $('panel').classList.toggle('collapsed');
    $('btn-panel-toggle').textContent = closed ? 'Controls' : 'Hide';
  });

  // ECS Explorer Drawer
  const ecsDrawer = $('ecs-drawer');
  $('btn-ecs').addEventListener('click', () => {
    const open = ecsDrawer.classList.toggle('open');
    if (open && !state.ecsExplorer) {
      const bridge = createWasmEcsBridge({
        getExports: () => sim.ex,
        getHandle: () => sim.handle,
        prefix: 'torn_',
        onMutated: () => sim.pullAll(),
      });
      state.ecsExplorer = new EcsWorldExplorer({
        containerEl: $('ecs-mount'),
        bridge,
      });
    }
    state.ecsExplorer?.refresh?.();
  });

  // Pointer Orbit / Pan / Zoom + Ground Steer Raycast
  let dragging = false;
  let dragButton = 0;
  let lastX = 0, lastY = 0;
  let downX = 0, downY = 0;

  function trySteerAtClient(clientX, clientY) {
    if (!state.lastInvVp) return;
    const rect = canvas.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2;
    const zNear = isWebGPU ? 0.0 : -1.0;
    const p0 = unprojectPoint(state.lastInvVp, ndcX, ndcY, zNear);
    const p1 = unprojectPoint(state.lastInvVp, ndcX, ndcY, 1.0);
    if (!p0 || !p1) return;
    const dy = p1[1] - p0[1];
    if (Math.abs(dy) < 1e-5) return;
    const t = -p0[1] / dy;
    if (t <= 0) return;
    const gx = Math.max(-180, Math.min(180, p0[0] + (p1[0] - p0[0]) * t));
    const gz = Math.max(-180, Math.min(180, p0[2] + (p1[2] - p0[2]) * t));
    sim.steerTarget(gx, gz);
  }

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    downX = lastX = e.clientX;
    downY = lastY = e.clientY;
    if (e.button === 0 && (state.steerMode || e.shiftKey)) {
      trySteerAtClient(e.clientX, e.clientY);
      return;
    }
    dragging = true;
    dragButton = e.button;
    canvas.setPointerCapture?.(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (dragButton === 2 || e.altKey) {
      const s = state.camDist * 0.0018;
      const rx = Math.cos(state.camYaw);
      const rz = -Math.sin(state.camYaw);
      const fx = Math.sin(state.camYaw);
      const fz = Math.cos(state.camYaw);
      state.camTarget[0] -= (rx * dx + fx * dy) * s;
      state.camTarget[2] -= (rz * dx + fz * dy) * s;
      state.followCore = false;
    } else {
      state.camYaw -= dx * 0.005;
      state.camPitch = Math.max(0.03, Math.min(1.25, state.camPitch + dy * 0.0045));
    }
  });
  canvas.addEventListener('pointerup', (e) => {
    dragging = false;
    if (e.button === 0 && state.steerMode && Math.hypot(e.clientX - downX, e.clientY - downY) < 4) {
      trySteerAtClient(e.clientX, e.clientY);
    }
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    state.camDist = Math.max(24, Math.min(340, state.camDist * (1 + e.deltaY * 0.0011)));
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.code === 'Space') {
      e.preventDefault();
      setPlaybackMode(state.playback === PLAY_FORWARD ? PLAY_PAUSE : PLAY_FORWARD);
    } else if (e.key === 'r' || e.key === 'R') {
      sim.reset(state.ef);
      syncSlidersFromSim();
    } else if (e.key === 'ArrowLeft') {
      setPlaybackMode(PLAY_PAUSE);
      sim.seekHistory(sim.telemetry[14] - 1);
    } else if (e.key === 'ArrowRight') {
      setPlaybackMode(PLAY_PAUSE);
      sim.seekHistory(sim.telemetry[14] + 1);
    }
  });

  // 2D Overlay for Steer Target Marker
  const ctx2d = overlay.getContext('2d');
  function drawOverlay() {
    const w = overlay.width;
    const h = overlay.height;
    ctx2d.clearRect(0, 0, w, h);
    if (!state.lastVp) return;
    if (sim.vortex[24] > 0.5) {
      const tx = sim.vortex[25];
      const tz = sim.vortex[26];
      const pt = projectPoint(state.lastVp, tx, 0.25, tz, w, h);
      if (pt) {
        const s = state.dpr;
        ctx2d.save();
        ctx2d.strokeStyle = 'rgba(77, 240, 255, 0.85)';
        ctx2d.lineWidth = 1.6 * s;
        ctx2d.beginPath();
        ctx2d.arc(pt[0], pt[1], 10 * s, 0, Math.PI * 2);
        ctx2d.stroke();
        ctx2d.beginPath();
        ctx2d.moveTo(pt[0] - 14 * s, pt[1]); ctx2d.lineTo(pt[0] - 5 * s, pt[1]);
        ctx2d.moveTo(pt[0] + 5 * s, pt[1]); ctx2d.lineTo(pt[0] + 14 * s, pt[1]);
        ctx2d.moveTo(pt[0], pt[1] - 14 * s); ctx2d.lineTo(pt[0], pt[1] - 5 * s);
        ctx2d.moveTo(pt[0], pt[1] + 5 * s); ctx2d.lineTo(pt[0], pt[1] + 14 * s);
        ctx2d.stroke();
        ctx2d.restore();
      }
    }
  }

  // Main Render Loop
  let lastT = performance.now();
  let uiTick = 0;

  function frame(now) {
    const dt = Math.min(0.04, Math.max(0.001, (now - lastT) * 0.001));
    lastT = now;

    const simT = now * 0.001;
    if (state.playback !== PLAY_PAUSE) {
      sim.step(dt);
    }

    // Lightning flash envelope
    if (state.lightningOn && state.playback === PLAY_FORWARD) {
      state.nextFlashT -= dt;
      if (state.nextFlashT <= 0) {
        state.lightningVal = 1.0;
        state.nextFlashT = 5.5 + Math.random() * 9.0;
        audio.triggerThunder();
      }
      state.lightningVal = Math.max(0.0, state.lightningVal - dt * 2.6);
    } else {
      state.lightningVal = 0.0;
    }

    if (state.followCore) {
      state.camTarget[0] += (sim.vortex[0] - state.camTarget[0]) * Math.min(1, dt * 3.5);
      state.camTarget[2] += (sim.vortex[2] - state.camTarget[2]) * Math.min(1, dt * 3.5);
    }

    const cp = Math.cos(state.camPitch);
    const eye = [
      state.camTarget[0] + Math.sin(state.camYaw) * cp * state.camDist,
      state.camTarget[1] + Math.sin(state.camPitch) * state.camDist,
      state.camTarget[2] + Math.cos(state.camYaw) * cp * state.camDist,
    ];
    const aspect = state.viewW / Math.max(1, state.viewH);
    const proj = isWebGPU
      ? mat4PerspectiveZO(50 * DEG2RAD, aspect, 0.8, 950)
      : mat4PerspectiveNO(50 * DEG2RAD, aspect, 0.8, 950);
    const view = mat4LookAt(eye, state.camTarget, [0, 1, 0]);
    const vp = mat4Mul(proj, view);
    const invVp = mat4Invert(vp);
    state.lastVp = vp;
    state.lastInvVp = invVp;

    const distCore = Math.hypot(eye[0] - sim.vortex[0], eye[2] - sim.vortex[2]);
    audio.update(sim.telemetry[18], distCore, state.playback);

    renderer.render({
      viewProj: vp,
      invViewProj: invVp,
      eyePos: eye,
      time: sim.vortex[20] || simT,
      lightning: state.lightningVal,
      bodies: sim.bodies,
      particles: sim.particles,
      vortex: sim.vortex,
      scour: sim.scour,
    });
    drawOverlay();

    if (++uiTick % 3 === 0) {
      const tel = sim.telemetry;
      const ef = Math.round(tel[4]);
      const hMin = Math.round(tel[12]);
      const hMax = Math.round(tel[13]);
      const hCur = Math.round(tel[14]);
      if (!state.scrubbing) {
        scrubber.min = String(hMin);
        scrubber.max = String(Math.max(hMin, hMax));
        scrubber.value = String(hCur);
      }
      const modeLabel = state.playback === PLAY_REWIND ? 'REW' : (state.playback === PLAY_PAUSE ? 'PAUSE' : 'LIVE');
      $('timeline-readout').textContent = `${modeLabel} · ${tel[9].toFixed(1)}s · ${hCur}/${hMax}`;
      $('hud-stats').textContent =
        `EF${ef} · ${Math.round(tel[0])} ents · ${Math.round(tel[2])} joints · ` +
        `gust ${tel[5].toFixed(0)} m/s (${Math.round(tel[5] * 2.237)} mph) · ` +
        `ΔP ${tel[6].toFixed(0)} hPa · ${Math.round(tel[8])} aloft · ${Math.round(tel[7])} broken`;

      if (state.ecsExplorer && ecsDrawer.classList.contains('open')) {
        state.ecsExplorer.refresh?.();
      }
    }

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

boot();
