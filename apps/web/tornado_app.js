// Tornado 3D — Zero-import WASM client + WebGPU/WebGL2 + Debug Wireframe + Object POV + 3D Storm Audio

import {
  BODY_PACK_STRIDE,
  BODY_DEBUG_STRIDE,
  AUDIO_EVENT_MAX,
  AUDIO_EVENT_STRIDE,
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
  AERO_CLASS_NAMES,
  MK_RAGDOLL_HEAD,
  MK_RAGDOLL_TORSO,
  MK_VEHICLE,
  describeBody,
} from './tornado_constants.js';
import { TornadoWebGPURenderer } from './tornado_webgpu.js';
import { TornadoWebGLRenderer } from './tornado_webgl.js';
import { TornadoAudioEngine } from './tornado_audio.js';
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
  if (cw <= 0.01) return null;
  const ndcX = cx / cw;
  const ndcY = cy / cw;
  if (ndcX < -1.15 || ndcX > 1.15 || ndcY < -1.15 || ndcY > 1.15) return null;
  return [(ndcX * 0.5 + 0.5) * w, (0.5 - ndcY * 0.5) * h, cw];
}

function quatRotateVec(qx, qy, qz, qw, vx, vy, vz) {
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

function norm3(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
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

    const cPtr = ex.blood_alloc(32, 16) >>> 0;
    ex.torn_counts(this.handle, cPtr, 8);
    const counts = Array.from(new Uint32Array(this.mem.buffer, cPtr, 8));
    ex.blood_free(cPtr, 32);

    this.nBodies = counts[0];
    this.nParticles = counts[1];
    this.nVortex = counts[2] || VORTEX_OUT_LEN;
    this.nScour = counts[3] || SCOUR_MAX;
    this.nTel = counts[4] || TELEMETRY_LEN;
    this.debugStride = counts[6] || BODY_DEBUG_STRIDE;
    this.audioEvtMax = counts[7] || AUDIO_EVENT_MAX;

    this.bodies = new Float32Array(this.nBodies * BODY_PACK_STRIDE);
    this.bodyDebug = new Float32Array(this.nBodies * this.debugStride);
    this.audioEvents = new Float32Array(this.audioEvtMax * AUDIO_EVENT_STRIDE);
    this.audioEventFloats = 0;
    this.particles = new Float32Array(this.nParticles * PARTICLE_STRIDE);
    this.vortex = new Float32Array(this.nVortex);
    this.scour = new Float32Array(this.nScour * 3);
    this.telemetry = new Float32Array(this.nTel);

    const maxBytes = Math.max(
      this.bodies.byteLength,
      this.bodyDebug.byteLength,
      this.audioEvents.byteLength,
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
    if (ex.torn_read_body_debug) {
      const nd = ex.torn_read_body_debug(this.handle, p, this.bodyDebug.length);
      this.bodyDebug.set(new Float32Array(this.mem.buffer, p, nd));
    }
    if (ex.torn_read_audio_events) {
      const na = ex.torn_read_audio_events(this.handle, p, this.audioEvents.length);
      this.audioEventFloats = na;
      if (na > 0) this.audioEvents.set(new Float32Array(this.mem.buffer, p, na));
    } else {
      this.audioEventFloats = 0;
    }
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
    this.pullAll();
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

const $ = (id) => document.getElementById(id);

async function boot() {
  const canvas = $('tornado-canvas');
  const overlay = $('hud-overlay');
  const badge = $('renderer-badge');
  const popup = $('debug-popup');
  const povBanner = $('pov-banner');
  const params = new URLSearchParams(window.location.search);

  const rawEf = params.has('ef') ? Number.parseInt(params.get('ef'), 10) : 4;
  const initialEf = Number.isNaN(rawEf) ? 4 : Math.max(0, Math.min(5, rawEf));
  const camKey = CAMERA_PRESETS[params.get('cam')] ? params.get('cam') : 'aerial';
  const warmupSteps = Math.max(0, Math.min(1800, Number.parseInt(params.get('steps') ?? '0', 10) || 0));
  const rewindParam = params.has('rewind') ? Math.max(0, Number.parseInt(params.get('rewind'), 10) || 0) : null;
  const initDebug = params.get('debug') === '1';
  const initHoverAuto = params.get('hover') === 'auto';
  const initPovParam = params.get('pov');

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

  const audio = new TornadoAudioEngine();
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
    boltPos: [40, 85, -45],
    nextFlashT: 6.5,
    steerMode: false,
    scrubbing: false,
    // Debug wireframe & hover
    debugMode: initDebug,
    xrayWireframe: false,
    hoveredIdx: -1,
    hoverAuto: initHoverAuto,
    pointerX: -999,
    pointerY: -999,
    // Object POV camera
    povIdx: -1,
    povDist: 0.0, // 0 = 1st-person POV (hides own mesh), >0 = chase follow
    povTumble: false,
    povYawOff: 0.0,
    povPitchOff: 0.05,
    // Viewport
    viewW: window.innerWidth,
    viewH: window.innerHeight,
    dpr: Math.min(window.devicePixelRatio || 1, 2),
    lastVp: null,
    lastInvVp: null,
    ecsExplorer: null,
  };

  function bodyLabel(idx) {
    if (idx < 0 || idx >= sim.nBodies) return '';
    const o = idx * BODY_PACK_STRIDE;
    const d = idx * sim.debugStride;
    return describeBody(idx, sim.bodies[o + 7], sim.bodyDebug[d + 10] || 0);
  }

  function findFirstByMesh(mkTarget, groupOffset = 0) {
    let seen = 0;
    for (let i = 0; i < sim.nBodies; i++) {
      if (Math.round(sim.bodies[i * BODY_PACK_STRIDE + 7]) === mkTarget) {
        if (seen === groupOffset) return i;
        seen++;
      }
    }
    return -1;
  }

  function findBestAirborne(excludeIdx = -1) {
    let best = -1;
    let bestScore = -1;
    for (let i = 0; i < sim.nBodies; i++) {
      if (i === excludeIdx) continue;
      const o = i * BODY_PACK_STRIDE;
      const y = sim.bodies[o + 1];
      const intact = sim.bodies[o + 14];
      const mk = Math.round(sim.bodies[o + 7]);
      if (intact < 0.5 && y > 3.5) {
        const d = i * sim.debugStride;
        const spd = Math.hypot(sim.bodyDebug[d + 1], sim.bodyDebug[d + 2], sim.bodyDebug[d + 3]);
        const bonus = (mk === 1 || mk === 3 || mk === 17 || mk === 7) ? 20 : 0;
        const score = y + spd * 0.5 + bonus;
        if (score > bestScore) { bestScore = score; best = i; }
      }
    }
    if (best >= 0) return best;
    return findFirstByMesh(MK_RAGDOLL_HEAD, 0);
  }

  function enterPov(idx, dist = 0.0) {
    if (idx < 0 || idx >= sim.nBodies) return;
    state.povIdx = idx;
    state.povDist = dist;
    // Frame the roaring tornado core straight ahead when entering POV!
    const o = idx * BODY_PACK_STRIDE;
    const bx = sim.bodies[o], bz = sim.bodies[o + 2];
    const qx = sim.bodies[o + 3], qy = sim.bodies[o + 4], qz = sim.bodies[o + 5], qw = sim.bodies[o + 6];
    const objFwd = quatRotateVec(qx, qy, qz, qw, 0, 0, 1);
    const baseYaw = Math.atan2(objFwd[0], objFwd[2]);
    const toCoreYaw = Math.atan2(sim.vortex[0] - bx, sim.vortex[2] - bz);
    state.povYawOff = toCoreYaw - baseYaw;
    state.povPitchOff = 0.14;
    state.followCore = false;
    updatePovUi();
  }

  function exitPov() {
    state.povIdx = -1;
    updatePovUi();
  }

  function updatePovUi() {
    const active = state.povIdx >= 0;
    povBanner.classList.toggle('show', active);
    $('btn-pov-exit').style.display = active ? 'inline-block' : 'none';
    if (active) {
      $('pov-target-name').textContent = bodyLabel(state.povIdx);
      $('btn-pov-mode').textContent = state.povDist <= 0.1 ? '1st Person' : 'Chase';
      $('btn-pov-orient').textContent = state.povTumble ? 'Tumble' : 'Stabilized';
    }
  }

  // Apply URL `?pov=...`
  if (initPovParam) {
    if (initPovParam === 'ragdoll') {
      const idx = findFirstByMesh(MK_RAGDOLL_HEAD, 0);
      if (idx >= 0) enterPov(idx, 3.2);
    } else if (initPovParam === 'truck') {
      const idx = findFirstByMesh(MK_VEHICLE, 0);
      if (idx >= 0) enterPov(idx, 0.0);
    } else if (initPovParam === 'airborne') {
      const idx = findBestAirborne();
      if (idx >= 0) enterPov(idx, 0.0);
    } else {
      const parsed = Number.parseInt(initPovParam, 10);
      if (!Number.isNaN(parsed) && parsed >= 0 && parsed < sim.nBodies) enterPov(parsed, 0.0);
    }
  }

  function updateDebugButtons() {
    $('btn-debug').classList.toggle('active', state.debugMode);
    $('btn-xray').style.display = state.debugMode ? 'inline-block' : 'none';
    $('btn-xray').classList.toggle('active', state.xrayWireframe);
    if (!state.debugMode) popup.style.display = 'none';
  }
  updateDebugButtons();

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
      exitPov();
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

  // Quick POV Buttons
  $('btn-pov-p1').addEventListener('click', () => {
    const idx = findFirstByMesh(MK_RAGDOLL_HEAD, 0);
    if (idx >= 0) enterPov(idx, 3.0);
  });
  $('btn-pov-p2').addEventListener('click', () => {
    const idx = findFirstByMesh(MK_RAGDOLL_HEAD, 1);
    if (idx >= 0) enterPov(idx, 3.0);
  });
  $('btn-pov-truck').addEventListener('click', () => {
    const idx = findFirstByMesh(MK_VEHICLE, 0);
    if (idx >= 0) enterPov(idx, 0.0);
  });
  $('btn-pov-air').addEventListener('click', () => {
    const idx = findBestAirborne(state.povIdx);
    if (idx >= 0) enterPov(idx, 0.0);
  });
  $('btn-pov-exit').addEventListener('click', exitPov);

  // POV Banner Actions
  $('btn-pov-mode').addEventListener('click', () => {
    state.povDist = state.povDist <= 0.1 ? 5.5 : 0.0;
    updatePovUi();
  });
  $('btn-pov-orient').addEventListener('click', () => {
    state.povTumble = !state.povTumble;
    updatePovUi();
  });
  $('btn-pov-next').addEventListener('click', () => {
    enterPov(findBestAirborne(state.povIdx), state.povDist);
  });
  $('btn-pov-close').addEventListener('click', exitPov);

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
  $('btn-debug').addEventListener('click', () => {
    state.debugMode = !state.debugMode;
    updateDebugButtons();
  });
  $('btn-xray').addEventListener('click', () => {
    state.xrayWireframe = !state.xrayWireframe;
    updateDebugButtons();
  });
  $('btn-sound').addEventListener('click', () => {
    const next = !audio.enabled;
    audio.setEnabled(next);
    $('btn-sound').classList.toggle('active', next);
    $('btn-sound').textContent = next ? 'Sound On' : 'Sound';
  });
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

  // Pick nearest projected body under pointer (in CSS pixels)
  function pickBodyAt(clientX, clientY, maxPx = 28) {
    if (!state.lastVp) return -1;
    const rect = canvas.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    let best = -1;
    let bestD = maxPx;
    for (let i = 0; i < sim.nBodies; i++) {
      if (state.povIdx === i && state.povDist <= 0.1) continue;
      const o = i * BODY_PACK_STRIDE;
      const pt = projectPoint(state.lastVp, sim.bodies[o], sim.bodies[o + 1], sim.bodies[o + 2], rect.width, rect.height);
      if (!pt) continue;
      const d = Math.hypot(pt[0] - px, pt[1] - py);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  // Pointer Orbit / Pan / Zoom + Ground Steer Raycast + Click-to-Object POV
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
    state.pointerX = e.clientX;
    state.pointerY = e.clientY;
    if (!dragging) {
      if (state.debugMode) {
        state.hoverAuto = false;
        state.hoveredIdx = pickBodyAt(e.clientX, e.clientY, 28);
      }
      return;
    }
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (state.povIdx >= 0) {
      state.povYawOff -= dx * 0.006;
      state.povPitchOff = Math.max(-1.1, Math.min(1.1, state.povPitchOff + dy * 0.005));
    } else if (dragButton === 2 || e.altKey) {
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
    if (e.button === 0 && !e.shiftKey && !state.steerMode && Math.hypot(e.clientX - downX, e.clientY - downY) < 5) {
      const hit = pickBodyAt(e.clientX, e.clientY, 28);
      if (hit >= 0) {
        const mk = Math.round(sim.bodies[hit * BODY_PACK_STRIDE + 7]);
        const defaultDist = (mk === MK_RAGDOLL_HEAD || mk === MK_RAGDOLL_TORSO) ? 2.8 : 0.0;
        enterPov(hit, defaultDist);
      }
    }
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (state.povIdx >= 0) {
      const next = state.povDist + e.deltaY * 0.025;
      state.povDist = next < 1.2 ? 0.0 : Math.min(48, next);
      updatePovUi();
    } else {
      state.camDist = Math.max(24, Math.min(340, state.camDist * (1 + e.deltaY * 0.0011)));
    }
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.code === 'Space') {
      e.preventDefault();
      setPlaybackMode(state.playback === PLAY_FORWARD ? PLAY_PAUSE : PLAY_FORWARD);
    } else if (e.key === 'd' || e.key === 'D') {
      state.debugMode = !state.debugMode;
      updateDebugButtons();
    } else if (e.key === 'Escape') {
      exitPov();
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

  // 2D Overlay for Steer Marker, Debug Hoverable Points, Vector Arrows & Popup Leader Line
  const ctx2d = overlay.getContext('2d');
  function drawOverlay() {
    const w = overlay.width;
    const h = overlay.height;
    const s = state.dpr;
    ctx2d.clearRect(0, 0, w, h);
    if (!state.lastVp) return;

    // Steer target reticle
    if (sim.vortex[24] > 0.5) {
      const pt = projectPoint(state.lastVp, sim.vortex[25], 0.25, sim.vortex[26], w, h);
      if (pt) {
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

    if (!state.debugMode) {
      popup.style.display = 'none';
      return;
    }

    if (state.hoverAuto && state.hoveredIdx < 0) {
      state.hoveredIdx = findBestAirborne();
    }

    // Draw hoverable anchor dots for every body
    ctx2d.save();
    let hovPt = null;
    for (let i = 0; i < sim.nBodies; i++) {
      if (state.povIdx === i && state.povDist <= 0.1) continue;
      const o = i * BODY_PACK_STRIDE;
      const bx = sim.bodies[o], by = sim.bodies[o + 1], bz = sim.bodies[o + 2];
      const pt = projectPoint(state.lastVp, bx, by, bz, w, h);
      if (!pt) continue;
      const mk = Math.round(sim.bodies[o + 7]);
      const intact = sim.bodies[o + 14];
      const isHov = i === state.hoveredIdx;
      const isPov = i === state.povIdx;
      let col = 'rgba(245, 188, 72, 0.85)';
      if (isPov) col = '#ffdc3d';
      else if (isHov) col = '#4df0ff';
      else if (mk >= 10 && mk <= 12) col = '#ff57b8';
      else if (by > 4.2 && intact < 0.5) col = '#ff9030';
      else if (intact > 0.5) col = 'rgba(62, 234, 194, 0.72)';

      const r = (isHov || isPov) ? 5.2 * s : 2.6 * s;
      ctx2d.fillStyle = col;
      ctx2d.beginPath();
      if (isHov || isPov) {
        ctx2d.moveTo(pt[0], pt[1] - r * 1.4);
        ctx2d.lineTo(pt[0] + r * 1.4, pt[1]);
        ctx2d.lineTo(pt[0], pt[1] + r * 1.4);
        ctx2d.lineTo(pt[0] - r * 1.4, pt[1]);
        ctx2d.closePath();
        ctx2d.fill();
        ctx2d.strokeStyle = '#ffffff';
        ctx2d.lineWidth = 1.4 * s;
        ctx2d.stroke();
      } else {
        ctx2d.arc(pt[0], pt[1], r, 0, Math.PI * 2);
        ctx2d.fill();
      }

      if (isHov) {
        hovPt = [pt[0] / s, pt[1] / s];
        const d = i * sim.debugStride;
        const vx = sim.bodyDebug[d + 1], vy = sim.bodyDebug[d + 2], vz = sim.bodyDebug[d + 3];
        const wx = sim.bodyDebug[d + 4], wy = sim.bodyDebug[d + 5], wz = sim.bodyDebug[d + 6];
        // Velocity vector (cyan)
        const vEnd = projectPoint(state.lastVp, bx + vx * 0.25, by + vy * 0.25, bz + vz * 0.25, w, h);
        if (vEnd) {
          ctx2d.strokeStyle = '#4df0ff';
          ctx2d.lineWidth = 2.0 * s;
          ctx2d.beginPath();
          ctx2d.moveTo(pt[0], pt[1]);
          ctx2d.lineTo(vEnd[0], vEnd[1]);
          ctx2d.stroke();
        }
        // Local wind vector (amber)
        const wEnd = projectPoint(state.lastVp, bx + wx * 0.16, by + wy * 0.16, bz + wz * 0.16, w, h);
        if (wEnd) {
          ctx2d.strokeStyle = '#ffb84d';
          ctx2d.lineWidth = 2.0 * s;
          ctx2d.beginPath();
          ctx2d.moveTo(pt[0], pt[1]);
          ctx2d.lineTo(wEnd[0], wEnd[1]);
          ctx2d.stroke();
        }
      }
    }

    // Floating ECS details popup with 2-leg leader line
    if (hovPt && state.hoveredIdx >= 0) {
      const i = state.hoveredIdx;
      const o = i * BODY_PACK_STRIDE;
      const d = i * sim.debugStride;
      const entId = Math.round(sim.bodyDebug[d]);
      const vx = sim.bodyDebug[d + 1], vy = sim.bodyDebug[d + 2], vz = sim.bodyDebug[d + 3];
      const vMag = Math.hypot(vx, vy, vz);
      const wx = sim.bodyDebug[d + 4], wy = sim.bodyDebug[d + 5], wz = sim.bodyDebug[d + 6];
      const wMag = Math.hypot(wx, wy, wz);
      const mass = sim.bodyDebug[d + 7];
      const aeroCls = AERO_CLASS_NAMES[Math.round(sim.bodyDebug[d + 8])] || 'Solid';
      const failSpd = sim.bodyDebug[d + 9];
      const stress = Math.min(2.0, Math.max(0, sim.bodyDebug[d + 11] || 0));
      const intact = sim.bodies[o + 14] > 0.5;
      const status = intact ? 'INTACT' : (sim.bodies[o + 1] > 4.2 ? 'AIRBORNE' : 'DYNAMIC');

      const px = hovPt[0], py = hovPt[1];
      const placeLeft = px > state.viewW - 580;
      const cardX = Math.max(16, Math.min(state.viewW - 548, placeLeft ? px - 266 : px + 44));
      const cardY = Math.max(76, Math.min(state.viewH - 280, py - 58));

      ctx2d.strokeStyle = 'rgba(77, 240, 255, 0.78)';
      ctx2d.lineWidth = 1.25 * s;
      const elbowX = (placeLeft ? px - 24 : px + 24) * s;
      const anchorX = (placeLeft ? cardX + 224 : cardX) * s;
      const anchorY = (cardY + 26) * s;
      ctx2d.beginPath();
      ctx2d.moveTo(px * s, py * s);
      ctx2d.lineTo(elbowX, anchorY);
      ctx2d.lineTo(anchorX, anchorY);
      ctx2d.stroke();

      popup.style.display = 'block';
      popup.style.left = `${cardX}px`;
      popup.style.top = `${cardY}px`;
      $('dp-title').textContent = bodyLabel(i);
      $('dp-meta').textContent = `e#${entId} · ${status} · ${aeroCls}`;
      $('dp-pos').textContent = `(${sim.bodies[o].toFixed(1)}, ${sim.bodies[o + 1].toFixed(1)}, ${sim.bodies[o + 2].toFixed(1)}) m`;
      $('dp-vel').textContent = `${vMag.toFixed(1)} m/s`;
      $('dp-wind').textContent = `${wMag.toFixed(1)} m/s`;
      $('dp-mass').textContent = mass > 0 ? `${mass.toFixed(0)} kg` : 'Static';
      $('dp-stress-row').style.display = failSpd > 0 ? 'flex' : 'none';
      if (failSpd > 0) {
        $('dp-stress-val').textContent = `${Math.round(stress * 100)}% (${failSpd.toFixed(0)} m/s)`;
        $('dp-stress-bar').style.width = `${Math.min(100, Math.round(stress * 100))}%`;
        $('dp-stress-bar').style.background = stress >= 1.0 ? '#e05a47' : (stress >= 0.7 ? '#e2a24a' : '#4df0ff');
      }
    } else {
      popup.style.display = 'none';
    }
    ctx2d.restore();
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
      if (state.playback === PLAY_FORWARD && sim.audioEventFloats > 0) {
        audio.playEvents(sim.audioEvents, sim.audioEventFloats);
      }
    }

    // Lightning flash envelope + 3D thunder at bolt position
    if (state.lightningOn && state.playback === PLAY_FORWARD) {
      state.nextFlashT -= dt;
      if (state.nextFlashT <= 0) {
        state.lightningVal = 1.0;
        state.nextFlashT = 5.5 + Math.random() * 8.5;
        state.boltPos = [
          sim.vortex[0] + (Math.random() - 0.5) * 140,
          75,
          sim.vortex[2] - 40 + (Math.random() - 0.5) * 90,
        ];
        audio.triggerThunder(state.boltPos[0], state.boltPos[1], state.boltPos[2]);
      }
      state.lightningVal = Math.max(0.0, state.lightningVal - dt * 2.5);
    } else {
      state.lightningVal = 0.0;
    }

    // Compute camera (either Orbit or Click-to-Object POV)
    let eye;
    let target;
    let upVec = [0, 1, 0];
    let localWindSpd = 0;
    let skipBodyIdx = -1;

    if (state.povIdx >= 0 && state.povIdx < sim.nBodies) {
      const i = state.povIdx;
      const o = i * BODY_PACK_STRIDE;
      const d = i * sim.debugStride;
      const bx = sim.bodies[o], by = sim.bodies[o + 1], bz = sim.bodies[o + 2];
      const qx = sim.bodies[o + 3], qy = sim.bodies[o + 4], qz = sim.bodies[o + 5], qw = sim.bodies[o + 6];
      const mk = Math.round(sim.bodies[o + 7]);
      const sy = sim.bodies[o + 9];
      localWindSpd = Math.hypot(sim.bodyDebug[d + 4], sim.bodyDebug[d + 5], sim.bodyDebug[d + 6]);

      const lookX = Math.sin(state.povYawOff) * Math.cos(state.povPitchOff);
      const lookY = Math.sin(state.povPitchOff);
      const lookZ = Math.cos(state.povYawOff) * Math.cos(state.povPitchOff);
      let fwd;
      if (state.povTumble) {
        fwd = norm3(quatRotateVec(qx, qy, qz, qw, lookX, lookY, lookZ));
        upVec = norm3(quatRotateVec(qx, qy, qz, qw, 0, 1, 0));
      } else {
        const objFwd = quatRotateVec(qx, qy, qz, qw, 0, 0, 1);
        const baseYaw = Math.atan2(objFwd[0], objFwd[2]);
        const yw = baseYaw + state.povYawOff;
        fwd = norm3([
          Math.sin(yw) * Math.cos(state.povPitchOff),
          Math.sin(state.povPitchOff),
          Math.cos(yw) * Math.cos(state.povPitchOff),
        ]);
      }

      if (state.povDist <= 0.1) {
        skipBodyIdx = i;
        const eyeOffY = mk === MK_VEHICLE ? 0.85 : Math.min(0.6, sy * 0.25);
        eye = [bx, Math.max(0.45, by + eyeOffY), bz];
        target = [eye[0] + fwd[0] * 25, eye[1] + fwd[1] * 25, eye[2] + fwd[2] * 25];
      } else {
        eye = [
          bx - fwd[0] * state.povDist,
          Math.max(0.65, by - fwd[1] * state.povDist + 0.9),
          bz - fwd[2] * state.povDist,
        ];
        target = [bx, by + 0.35, bz];
      }
    } else {
      if (state.followCore) {
        state.camTarget[0] += (sim.vortex[0] - state.camTarget[0]) * Math.min(1, dt * 3.5);
        state.camTarget[2] += (sim.vortex[2] - state.camTarget[2]) * Math.min(1, dt * 3.5);
      }
      const cp = Math.cos(state.camPitch);
      eye = [
        state.camTarget[0] + Math.sin(state.camYaw) * cp * state.camDist,
        state.camTarget[1] + Math.sin(state.camPitch) * state.camDist,
        state.camTarget[2] + Math.cos(state.camYaw) * cp * state.camDist,
      ];
      target = state.camTarget;
      const distCore = Math.hypot(eye[0] - sim.vortex[0], eye[2] - sim.vortex[2]);
      localWindSpd = (sim.telemetry[18] * 0.72) * Math.exp(-Math.max(0, distCore - sim.vortex[3]) / Math.max(35, sim.vortex[3] * 2.2));
    }

    const fwdListen = norm3([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
    audio.updateListener(eye, fwdListen, upVec);
    audio.updateStorm(sim.vortex[0], sim.vortex[2], sim.telemetry[18], sim.telemetry[22], localWindSpd, state.playback);

    const aspect = state.viewW / Math.max(1, state.viewH);
    const fov = state.povIdx >= 0 && state.povDist <= 0.1 ? 66 * DEG2RAD : 50 * DEG2RAD;
    const near = state.povIdx >= 0 ? 0.25 : 0.8;
    const proj = isWebGPU
      ? mat4PerspectiveZO(fov, aspect, near, 950)
      : mat4PerspectiveNO(fov, aspect, near, 950);
    const view = mat4LookAt(eye, target, upVec);
    const vp = mat4Mul(proj, view);
    const invVp = mat4Invert(vp);
    state.lastVp = vp;
    state.lastInvVp = invVp;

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
      debugMode: state.debugMode,
      xrayWireframe: state.xrayWireframe,
      hoveredIdx: state.debugMode ? state.hoveredIdx : -1,
      povIdx: state.povIdx,
      skipBodyIdx,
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

      if (state.povIdx >= 0) {
        const i = state.povIdx;
        const o = i * BODY_PACK_STRIDE;
        const d = i * sim.debugStride;
        const spd = Math.hypot(sim.bodyDebug[d + 1], sim.bodyDebug[d + 2], sim.bodyDebug[d + 3]);
        const wind = Math.hypot(sim.bodyDebug[d + 4], sim.bodyDebug[d + 5], sim.bodyDebug[d + 6]);
        $('pov-telemetry').textContent = `Alt ${sim.bodies[o + 1].toFixed(1)}m · Spd ${spd.toFixed(1)} m/s · Wind ${wind.toFixed(0)} m/s`;
      }

      if (state.ecsExplorer && ecsDrawer.classList.contains('open')) {
        state.ecsExplorer.refresh?.();
      }
    }

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

boot();
