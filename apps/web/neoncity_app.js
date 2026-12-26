// Neon City — Zero-import WASM client + Isometric 3D Camera + Dynamic LOD Offloading + UI controller

import * as NC from './neoncity_constants.js';
import {
  HALF_CITY,
  LAYOUT_LEN,
  DEFAULT_CITY_LAYOUT,
  BUILDING_STRIDE,
  SIGNAL_STRIDE,
  CAR_STRIDE,
  FLYER_STRIDE,
  PED_STRIDE,
  TELEMETRY_LEN,
  LOD_NAMES,
  LAYER_BUILDINGS,
  LAYER_SIGNALS,
  LAYER_CARS,
  LAYER_SKY_L1,
  LAYER_SKY_L23,
  LAYER_PEDS,
} from './neoncity_constants.js';
import { NeonCityWebGPURenderer } from './neoncity_webgpu.js';
import { NeonAudioEngine } from './neoncity_audio.js';
import { NeonDebugPanel } from './neoncity_debug_panel.js';
import { createWasmEcsBridge } from './ecs_explorer.js';

const DEFAULT_SEED = 0x4E454F4E20260001n;
const PAN_LIMIT = 780.0;

const DEFAULT_CAR_KINDS = ['MUSCLE', 'SEDAN', 'CAB', 'TRUCK', 'NCPD'];
const DEFAULT_FLYER_KINDS = ['SPINNER', 'AV4', 'DRONE', 'SKY NCPD'];
const DEFAULT_PED_STATES = ['WALKING', 'CHATTING', 'BROWSING', 'HAILING', 'FLEEING', 'WATCHING'];
const DEFAULT_BUILDING_STYLES = ['CORPO MEGA', 'DOWNTOWN NEON', 'SPRAWL', 'WATERFRONT'];

function getCarKinds() {
  return Array.isArray(NC.CAR_KINDS) && NC.CAR_KINDS.length >= 5 ? NC.CAR_KINDS : DEFAULT_CAR_KINDS;
}

function getFlyerKinds() {
  return Array.isArray(NC.FLYER_KINDS) && NC.FLYER_KINDS.includes('AV4') ? NC.FLYER_KINDS : DEFAULT_FLYER_KINDS;
}

function getPedStates() {
  return Array.isArray(NC.PED_STATES) && NC.PED_STATES.length > 0 ? NC.PED_STATES : DEFAULT_PED_STATES;
}

function getBuildingStyles() {
  return Array.isArray(NC.BUILDING_STYLES) && NC.BUILDING_STYLES.length > 0 ? NC.BUILDING_STYLES : DEFAULT_BUILDING_STYLES;
}

function safeEnum(table, idx, fallback) {
  if (Array.isArray(table) && idx >= 0 && idx < table.length && table[idx] !== undefined) {
    return String(table[idx]);
  }
  return fallback;
}

// Layer masks matching dynamic camera-scale LOD offloading tiers (1,536m city)
const LOD_VIEW_RADIUS = [235, 440, 740, 1180];
const LOD_LAYER_MASKS = [
  LAYER_BUILDINGS | LAYER_SIGNALS | LAYER_CARS | LAYER_SKY_L1 | LAYER_SKY_L23 | LAYER_PEDS, // L0 Street
  LAYER_BUILDINGS | LAYER_SIGNALS | LAYER_CARS | LAYER_SKY_L1 | LAYER_SKY_L23,              // L1 Downtown
  LAYER_BUILDINGS | LAYER_SKY_L1 | LAYER_SKY_L23,                                           // L2 Skyline
  LAYER_BUILDINGS | LAYER_SKY_L23,                                                          // L3 Whole City
];

// ── Lightweight column-major 4x4 matrix math ─────────────────────────────────

function mat4Perspective(fovRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovRad * 0.5);
  const nf = 1.0 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = far * nf; // WebGPU NDC z in [0..1]
  out[11] = -1;
  out[14] = far * near * nf;
  return out;
}

function mat4LookAt(eye, target, up) {
  let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
  let zl = Math.hypot(zx, zy, zz) || 1;
  zx /= zl; zy /= zl; zz /= zl;
  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  let xl = Math.hypot(xx, xy, xz) || 1;
  xx /= xl; xy /= xl; xz /= xl;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  const out = new Float32Array(16);
  out[0] = xx; out[4] = xy; out[8] = xz; out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[1] = yx; out[5] = yy; out[9] = yz; out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[2] = zx; out[6] = zy; out[10] = zz; out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[15] = 1;
  return out;
}

function mat4Mul(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
    out[c * 4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
    out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
    out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function mat4Invert(m) {
  const inv = new Float32Array(16);
  inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10];
  inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10];
  inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9];
  inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9];
  inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10];
  inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] - m[12] * m[2] * m[11] + m[12] * m[3] * m[10];
  inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9];
  inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9];
  inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6];
  inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6];
  inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5];
  inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5];
  inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6];
  inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6];
  inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5];
  inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5];
  const det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
  if (Math.abs(det) < 1e-8) return new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
  const s = 1 / det;
  for (let i = 0; i < 16; i++) inv[i] *= s;
  return inv;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function popcount32(n) {
  let x = n >>> 0;
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function safeLodName(tier) {
  if (Array.isArray(LOD_NAMES) && LOD_NAMES[tier] !== undefined) return String(LOD_NAMES[tier]);
  if (LOD_NAMES && typeof LOD_NAMES === 'object' && LOD_NAMES[tier] !== undefined) return String(LOD_NAMES[tier]);
  return ['Street', 'Downtown', 'Skyline', 'City'][tier] || `L${tier}`;
}

// ── Zero-import WASM Bridge ──────────────────────────────────────────────────

class WasmBuffer {
  constructor(exports, align = 16) {
    this.e = exports;
    this.align = align;
    this.ptr = 0;
    this.bytes = 0;
  }

  ensureBytes(needed) {
    const req = Math.max(needed, 16) >>> 0;
    if (req <= this.bytes && this.ptr !== 0) return this.ptr;
    const next = Math.max(req, this.bytes ? this.bytes * 2 : 256) >>> 0;
    if (this.ptr !== 0) this.e.blood_free(this.ptr, this.bytes);
    const p = this.e.blood_alloc(next, this.align) >>> 0;
    if (!p) throw new Error(`blood_alloc(${next}) returned 0`);
    this.ptr = p;
    this.bytes = next;
    return p;
  }

  u8View(n) {
    const p = this.ensureBytes(n);
    return new Uint8Array(this.e.memory.buffer, p, n);
  }

  u32View(n) {
    const p = this.ensureBytes(n * 4);
    return new Uint32Array(this.e.memory.buffer, p, n);
  }

  f32View(n) {
    const p = this.ensureBytes(n * 4);
    return new Float32Array(this.e.memory.buffer, p, n);
  }

  free() {
    if (this.ptr !== 0) {
      this.e.blood_free(this.ptr, this.bytes);
      this.ptr = 0;
      this.bytes = 0;
    }
  }
}

class NeonCityWasm {
  constructor(exports) {
    this.e = exports;
    this.handle = 0n;
    this.countsBuf = new WasmBuffer(exports);
    this.buildingsBuf = new WasmBuffer(exports);
    this.signalsBuf = new WasmBuffer(exports);
    this.carsBuf = new WasmBuffer(exports);
    this.flyersBuf = new WasmBuffer(exports);
    this.pedsBuf = new WasmBuffer(exports);
    this.telBuf = new WasmBuffer(exports);
    this.layoutBuf = new WasmBuffer(exports);
    this.scriptBuf = new WasmBuffer(exports);
    this.audioCueBuf = new WasmBuffer(exports);
    this._utf8Enc = new TextEncoder();
    this._utf8Dec = new TextDecoder();

    this.buildings = new Float32Array(0);
    this.signals = new Float32Array(0);
    this.cars = new Float32Array(0);
    this.flyers = new Float32Array(0);
    this.peds = new Float32Array(0);
    this.telemetry = new Float32Array(TELEMETRY_LEN);
    this.layout = new Float32Array(DEFAULT_CITY_LAYOUT);

    this.buildingCount = 0;
    this.signalCount = 0;
    this.carCount = 0;
    this.flyerCount = 0;
    this.pedCount = 0;
    this.buildingsRev = -1;
    this.cityGen = 0;
    this.currentSeed = DEFAULT_SEED;
    this.chunkMaskLo = 0xffffffff;
    this.chunkMaskHi = 0xffffffff;
  }

  static async load(url = '/neoncity.wasm') {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    let instance;
    if (typeof WebAssembly.instantiateStreaming === 'function') {
      try {
        instance = (await WebAssembly.instantiateStreaming(res.clone(), {})).instance;
      } catch {
        instance = (await WebAssembly.instantiate(await res.arrayBuffer(), {})).instance;
      }
    } else {
      instance = (await WebAssembly.instantiate(await res.arrayBuffer(), {})).instance;
    }
    const e = instance.exports;
    if (typeof e.__wasm_call_ctors === 'function') e.__wasm_call_ctors();
    return new NeonCityWasm(e);
  }

  readLayout() {
    if (this.handle === 0n || typeof this.e.neon_read_layout !== 'function') return this.layout;
    const v = this.layoutBuf.f32View(LAYOUT_LEN);
    const n = this.e.neon_read_layout(this.handle, this.layoutBuf.ptr, LAYOUT_LEN) >>> 0;
    if (n >= 16) {
      this.layout.set(v.subarray(0, Math.min(n, LAYOUT_LEN)));
    }
    return this.layout;
  }

  open(seed) {
    const s = BigInt(seed);
    this.handle = BigInt(this.e.neon_open(s));
    if (this.handle === 0n) throw new Error('neon_open returned null handle');
    this.currentSeed = s;
    this.cityGen += 1;
    this.buildingsRev = -1;
    this.readLayout();
    this.pullFrame(true);
  }

  reset(seed) {
    if (this.handle === 0n || typeof this.e.neon_reset !== 'function') return;
    const s = BigInt(seed);
    this.e.neon_reset(this.handle, s);
    this.currentSeed = s;
    this.cityGen += 1;
    this.buildingsRev = -1;
    this.readLayout();
    this.pullFrame(true);
  }

  step(steps) {
    if (this.handle === 0n) return;
    this.e.neon_step(this.handle, steps >>> 0);
  }

  setViewport(focusX, focusZ, viewRadius, lodTier) {
    if (this.handle === 0n || typeof this.e.neon_set_viewport !== 'function') return;
    this.e.neon_set_viewport(this.handle, focusX, focusZ, viewRadius, lodTier >>> 0);
  }

  setParams(rainOn, rushHour, neonIntensity, speedMul) {
    if (this.handle === 0n || typeof this.e.neon_set_params !== 'function') return;
    this.e.neon_set_params(this.handle, rainOn ? 1 : 0, rushHour ? 1 : 0, neonIntensity, speedMul);
  }

  toggleSignal(x, z) {
    if (this.handle === 0n || typeof this.e.neon_toggle_signal !== 'function') return 0;
    return this.e.neon_toggle_signal(this.handle, x, z) >>> 0;
  }

  triggerSurge() {
    if (this.handle === 0n || typeof this.e.neon_trigger_surge !== 'function') return;
    this.e.neon_trigger_surge(this.handle);
  }

  setListener(x, y, z) {
    if (this.handle === 0n || typeof this.e.neon_set_listener !== 'function') return;
    this.e.neon_set_listener(this.handle, x, y, z);
  }

  pullFrame(forceBuildings = false) {
    const cv = this.countsBuf.u32View(9);
    this.e.neon_frame_counts(this.handle, this.countsBuf.ptr, 9);
    const nBldg = cv[0] >>> 0;
    const nSig = cv[1] >>> 0;
    const nCar = cv[2] >>> 0;
    const nFly = cv[3] >>> 0;
    const nPed = cv[4] >>> 0;
    const nTel = cv[5] >>> 0;
    const rev = cv[6] >>> 0;
    this.chunkMaskLo = cv[7] >>> 0;
    this.chunkMaskHi = cv[8] >>> 0;

    if (nBldg > 0) {
      if (forceBuildings || rev !== this.buildingsRev || this.buildings.length !== nBldg) {
        const v = this.buildingsBuf.f32View(nBldg);
        this.e.neon_read_buildings(this.handle, this.buildingsBuf.ptr, nBldg);
        if (this.buildings.length !== nBldg) this.buildings = new Float32Array(nBldg);
        this.buildings.set(v.subarray(0, nBldg));
        this.buildingCount = Math.floor(nBldg / BUILDING_STRIDE);
        this.buildingsRev = rev;
      }
    } else {
      this.buildingCount = 0;
      this.buildingsRev = rev;
    }

    if (nSig > 0 && typeof this.e.neon_read_signals === 'function') {
      const v = this.signalsBuf.f32View(nSig);
      this.e.neon_read_signals(this.handle, this.signalsBuf.ptr, nSig);
      if (this.signals.length !== nSig) this.signals = new Float32Array(nSig);
      this.signals.set(v.subarray(0, nSig));
      this.signalCount = Math.floor(nSig / SIGNAL_STRIDE);
    } else {
      this.signalCount = 0;
    }

    if (nCar > 0 && typeof this.e.neon_read_cars === 'function') {
      const v = this.carsBuf.f32View(nCar);
      this.e.neon_read_cars(this.handle, this.carsBuf.ptr, nCar);
      if (this.cars.length !== nCar) this.cars = new Float32Array(nCar);
      this.cars.set(v.subarray(0, nCar));
      this.carCount = Math.floor(nCar / CAR_STRIDE);
    } else {
      this.carCount = 0;
    }

    if (nFly > 0 && typeof this.e.neon_read_flyers === 'function') {
      const v = this.flyersBuf.f32View(nFly);
      this.e.neon_read_flyers(this.handle, this.flyersBuf.ptr, nFly);
      if (this.flyers.length !== nFly) this.flyers = new Float32Array(nFly);
      this.flyers.set(v.subarray(0, nFly));
      this.flyerCount = Math.floor(nFly / FLYER_STRIDE);
    } else {
      this.flyerCount = 0;
    }

    if (nPed > 0 && typeof this.e.neon_read_peds === 'function') {
      const v = this.pedsBuf.f32View(nPed);
      this.e.neon_read_peds(this.handle, this.pedsBuf.ptr, nPed);
      if (this.peds.length !== nPed) this.peds = new Float32Array(nPed);
      this.peds.set(v.subarray(0, nPed));
      this.pedCount = Math.floor(nPed / PED_STRIDE);
    } else {
      this.pedCount = 0;
    }

    if (nTel > 0 && typeof this.e.neon_read_telemetry === 'function') {
      const v = this.telBuf.f32View(nTel);
      this.e.neon_read_telemetry(this.handle, this.telBuf.ptr, nTel);
      this.telemetry.set(v.subarray(0, Math.min(nTel, TELEMETRY_LEN)));
    }
  }

  _readUtf8(fn, extraArgs = []) {
    const need = fn(this.handle, ...extraArgs, 0, 0) >>> 0;
    if (need === 0) return '';
    this.scriptBuf.u8View(need);
    const read = fn(this.handle, ...extraArgs, this.scriptBuf.ptr, need) >>> 0;
    if (read === 0) return '';
    return this._utf8Dec.decode(new Uint8Array(this.e.memory.buffer, this.scriptBuf.ptr, Math.min(read, need)));
  }

  scriptCount() {
    if (typeof this.e.neon_script_count !== 'function' || this.handle === 0n) return 0;
    return this.e.neon_script_count(this.handle) >>> 0;
  }

  scriptSetEnabled(slotId, enabled) {
    if (typeof this.e.neon_script_set_enabled !== 'function' || this.handle === 0n) return false;
    return (this.e.neon_script_set_enabled(this.handle, slotId >>> 0, enabled ? 1 : 0) >>> 0) === 1;
  }

  scriptUpsert(slotId, enabled, src) {
    if (typeof this.e.neon_script_upsert !== 'function' || this.handle === 0n) return false;
    const bytes = this._utf8Enc.encode(String(src ?? ''));
    const view = this.scriptBuf.u8View(Math.max(bytes.length, 1));
    if (bytes.length > 0) view.set(bytes);
    return (this.e.neon_script_upsert(this.handle, slotId >>> 0, enabled ? 1 : 0, this.scriptBuf.ptr, bytes.length) >>> 0) === 1;
  }

  scriptReadSource(slotId) {
    if (typeof this.e.neon_script_read_source !== 'function' || this.handle === 0n) return '';
    try {
      return this._readUtf8(this.e.neon_script_read_source, [slotId >>> 0]);
    } catch {
      return '';
    }
  }

  scriptReadStatus() {
    if (typeof this.e.neon_script_read_status !== 'function' || this.handle === 0n) return null;
    try {
      const raw = this._readUtf8(this.e.neon_script_read_status, []);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  drainAudioCues() {
    if (typeof this.e.neon_drain_audio_cues !== 'function' || this.handle === 0n) return [];
    const need = this.e.neon_drain_audio_cues(this.handle, 0, 0) >>> 0;
    if (need === 0) return [];
    const view = this.audioCueBuf.f32View(need);
    const read = this.e.neon_drain_audio_cues(this.handle, this.audioCueBuf.ptr, need) >>> 0;
    if (read === 0) return [];
    return Array.from(view.subarray(0, Math.min(read, need)));
  }

  close() {
    if (this.handle !== 0n) {
      this.e.neon_close(this.handle);
      this.handle = 0n;
    }
    this.countsBuf.free();
    this.buildingsBuf.free();
    this.signalsBuf.free();
    this.carsBuf.free();
    this.flyersBuf.free();
    this.pedsBuf.free();
    this.telBuf.free();
    this.layoutBuf.free();
    this.scriptBuf.free();
    this.audioCueBuf.free();
  }
}

// ── Isometric-First 3D Camera ────────────────────────────────────────────────

const ISO_YAW = 0.78539816;   // 45 deg classic isometric azimuth

function getPresets(cityLayout = DEFAULT_CITY_LAYOUT) {
  const l = cityLayout && cityLayout.length >= 20 ? cityLayout : DEFAULT_CITY_LAYOUT;
  const corpoX = l[16];
  const corpoZ = l[17];
  const dtX = l[18];
  const dtZ = l[19];
  return {
    street: {
      target: [dtX, 5, dtZ],
      yaw: 0.72,
      pitch: -0.34,
      dist: 112,
      lod: 0,
    },
    downtown: {
      target: [(corpoX + dtX) * 0.5, 36, (corpoZ + dtZ) * 0.5],
      yaw: ISO_YAW,
      pitch: -0.52,
      dist: 365,
    },
    skyline: {
      target: [corpoX * 0.4, 48, corpoZ * 0.4],
      yaw: 0.88,
      pitch: -0.46,
      dist: 720,
    },
    metropolis: {
      target: [0, 18, 0],
      yaw: ISO_YAW,
      pitch: -0.64,
      dist: 1280,
    },
  };
}

class IsoCamera {
  constructor(cityLayout = DEFAULT_CITY_LAYOUT) {
    const def = getPresets(cityLayout).downtown;
    this.target = [...def.target];
    this.wantTarget = [...def.target];
    this.yaw = def.yaw;
    this.wantYaw = def.yaw;
    this.pitch = def.pitch;
    this.wantPitch = def.pitch;
    this.dist = def.dist;
    this.wantDist = def.dist;
    this.pos = [0, 110, 110];
    this.keys = new Set();
    this._recomputePos();
  }

  applyPreset(name, cityLayout = DEFAULT_CITY_LAYOUT) {
    const presets = getPresets(cityLayout);
    const p = presets[name] || presets.downtown;
    this.wantTarget = [...p.target];
    this.wantYaw = p.yaw;
    this.wantPitch = p.pitch;
    this.wantDist = p.dist;
  }

  _forwardVec(yaw, pitch) {
    const cp = Math.cos(pitch);
    return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
  }

  _recomputePos() {
    const fwd = this._forwardVec(this.yaw, this.pitch);
    this.pos[0] = this.target[0] - fwd[0] * this.dist;
    this.pos[1] = Math.max(2.5, this.target[1] - fwd[1] * this.dist);
    this.pos[2] = this.target[2] - fwd[2] * this.dist;
  }

  onDrag(dx, dy, button = 0, shiftKey = false) {
    if (button === 2 || shiftKey) {
      // Pan on XZ ground plane
      const fwdXZ = [-Math.sin(this.wantYaw), -Math.cos(this.wantYaw)];
      const rightXZ = [Math.cos(this.wantYaw), -Math.sin(this.wantYaw)];
      const scale = this.wantDist * 0.00145;
      this.wantTarget[0] = clamp(this.wantTarget[0] - rightXZ[0] * dx * scale + fwdXZ[0] * dy * scale, -PAN_LIMIT, PAN_LIMIT);
      this.wantTarget[2] = clamp(this.wantTarget[2] - rightXZ[1] * dx * scale + fwdXZ[1] * dy * scale, -PAN_LIMIT, PAN_LIMIT);
      return;
    }
    this.wantYaw -= dx * 0.0052;
    this.wantPitch = clamp(this.wantPitch - dy * 0.0046, -1.36, -0.14);
  }

  onWheel(deltaY) {
    this.wantDist = clamp(this.wantDist * Math.exp(deltaY * 0.00125), 24, 1750);
  }

  update(dt) {
    const k = this.keys;
    const rotIn = (k.has('KeyQ') ? 1 : 0) - (k.has('KeyE') ? 1 : 0);
    if (rotIn !== 0) {
      this.wantYaw += rotIn * 1.15 * dt;
    }

    let fwdIn = 0;
    let rightIn = 0;
    if (k.has('KeyW') || k.has('ArrowUp')) fwdIn += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) fwdIn -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) rightIn += 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) rightIn -= 1;

    if (fwdIn !== 0 || rightIn !== 0) {
      const boost = k.has('ShiftLeft') || k.has('ShiftRight') ? 2.2 : 1.0;
      const panSpeed = clamp(this.wantDist * 0.82, 36, 720) * boost * dt;
      const fwdXZ = [-Math.sin(this.wantYaw), -Math.cos(this.wantYaw)];
      const rightXZ = [Math.cos(this.wantYaw), -Math.sin(this.wantYaw)];
      const len = Math.hypot(fwdIn, rightIn) || 1;
      const mx = (fwdXZ[0] * fwdIn + rightXZ[0] * rightIn) / len;
      const mz = (fwdXZ[1] * fwdIn + rightXZ[1] * rightIn) / len;
      this.wantTarget[0] = clamp(this.wantTarget[0] + mx * panSpeed, -PAN_LIMIT, PAN_LIMIT);
      this.wantTarget[2] = clamp(this.wantTarget[2] + mz * panSpeed, -PAN_LIMIT, PAN_LIMIT);
    }

    const alpha = 1 - Math.exp(-9.5 * dt);
    this.yaw += (this.wantYaw - this.yaw) * alpha;
    this.pitch += (this.wantPitch - this.pitch) * alpha;
    this.dist += (this.wantDist - this.dist) * alpha;
    this.target[0] += (this.wantTarget[0] - this.target[0]) * alpha;
    this.target[1] += (this.wantTarget[1] - this.target[1]) * alpha;
    this.target[2] += (this.wantTarget[2] - this.target[2]) * alpha;
    this._recomputePos();
  }

  matrices(aspect) {
    const view = mat4LookAt(this.pos, this.target, [0, 1, 0]);
    const proj = mat4Perspective((40 * Math.PI) / 180, Math.max(0.1, aspect), 0.5, 4600.0);
    const viewProj = mat4Mul(proj, view);
    const invViewProj = mat4Invert(viewProj);
    const fwd = this._forwardVec(this.yaw, this.pitch);
    const rl = Math.hypot(-fwd[2], fwd[0]) || 1;
    const right = [-fwd[2] / rl, 0, fwd[0] / rl];
    return { view, proj, viewProj, invViewProj, fwd, right };
  }
}

// ── Ray / Screen-Space Picking ───────────────────────────────────────────────

function unprojectRay(canvas, clientX, clientY, invViewProj) {
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  const nx = ((clientX - rect.left) / w) * 2 - 1;
  const ny = 1 - ((clientY - rect.top) / h) * 2;
  const mul = (z) => {
    const x = invViewProj[0] * nx + invViewProj[4] * ny + invViewProj[8] * z + invViewProj[12];
    const y = invViewProj[1] * nx + invViewProj[5] * ny + invViewProj[9] * z + invViewProj[13];
    const zz = invViewProj[2] * nx + invViewProj[6] * ny + invViewProj[10] * z + invViewProj[14];
    const ww = invViewProj[3] * nx + invViewProj[7] * ny + invViewProj[11] * z + invViewProj[15];
    const iw = ww !== 0 ? 1 / ww : 1;
    return [x * iw, y * iw, zz * iw];
  };
  const p0 = mul(0.0);
  const p1 = mul(1.0);
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
  const dl = Math.hypot(dx, dy, dz) || 1;
  return { ro: p0, rd: [dx / dl, dy / dl, dz / dl], px: clientX - rect.left, py: clientY - rect.top, w, h };
}

function projectPoint(x, y, z, viewProj, w, h) {
  const cw = viewProj[3] * x + viewProj[7] * y + viewProj[11] * z + viewProj[15];
  if (cw <= 0.25) return null;
  const cx = (viewProj[0] * x + viewProj[4] * y + viewProj[8] * z + viewProj[12]) / cw;
  const cy = (viewProj[1] * x + viewProj[5] * y + viewProj[9] * z + viewProj[13]) / cw;
  return { sx: (cx * 0.5 + 0.5) * w, sy: (-cy * 0.5 + 0.5) * h, cw };
}

function raySphereHit(ro, rd, cx, cy, cz, r) {
  const ox = ro[0] - cx, oy = ro[1] - cy, oz = ro[2] - cz;
  const b = ox * rd[0] + oy * rd[1] + oz * rd[2];
  const c = ox * ox + oy * oy + oz * oz - r * r;
  const disc = b * b - c;
  if (disc < 0) return -1;
  const t = -b - Math.sqrt(disc);
  return t > 0.2 ? t : -1;
}

function rayBoxHit(ro, rd, bmin, bmax) {
  let tmin = -Infinity;
  let tmax = Infinity;
  for (let i = 0; i < 3; i++) {
    const inv = Math.abs(rd[i]) > 1e-6 ? 1 / rd[i] : 1e9;
    let t0 = (bmin[i] - ro[i]) * inv;
    let t1 = (bmax[i] - ro[i]) * inv;
    if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
    if (t0 > tmin) tmin = t0;
    if (t1 < tmax) tmax = t1;
    if (tmax < tmin) return -1;
  }
  return tmin > 0.2 ? tmin : tmax > 0.2 ? tmax : -1;
}

function pickCityObject(canvas, sim, clientX, clientY, viewProj, invViewProj) {
  const { ro, rd, px, py, w, h } = unprojectRay(canvas, clientX, clientY, invViewProj);

  let bestDyn = null;
  const considerDyn = (cand) => {
    if (!cand) return;
    if (!bestDyn || cand.t < bestDyn.t) bestDyn = cand;
  };

  // Flyers
  for (let i = 0; i < sim.flyerCount; i++) {
    const o = i * FLYER_STRIDE;
    const x = sim.flyers[o], y = sim.flyers[o + 1], z = sim.flyers[o + 2];
    const rt = raySphereHit(ro, rd, x, y, z, 3.6);
    if (rt > 0) considerDyn({ type: 'flyer', index: i, t: rt });
    else {
      const sp = projectPoint(x, y, z, viewProj, w, h);
      if (sp && Math.hypot(sp.sx - px, sp.sy - py) <= 22) {
        considerDyn({ type: 'flyer', index: i, t: sp.cw });
      }
    }
  }

  // Cars
  for (let i = 0; i < sim.carCount; i++) {
    const o = i * CAR_STRIDE;
    const x = sim.cars[o], y = sim.cars[o + 1], z = sim.cars[o + 2];
    const rt = raySphereHit(ro, rd, x, y + 0.9, z, 2.6);
    if (rt > 0) considerDyn({ type: 'car', index: i, t: rt });
    else {
      const sp = projectPoint(x, y + 0.9, z, viewProj, w, h);
      if (sp && Math.hypot(sp.sx - px, sp.sy - py) <= 20) {
        considerDyn({ type: 'car', index: i, t: sp.cw });
      }
    }
  }

  // Signals [x, z, ns_state, ew_state, timer, queue, chunk_id, id]
  for (let i = 0; i < sim.signalCount; i++) {
    const o = i * SIGNAL_STRIDE;
    const x = sim.signals[o], z = sim.signals[o + 1];
    const rt = raySphereHit(ro, rd, x, 3.8, z, 2.8);
    if (rt > 0) considerDyn({ type: 'signal', index: i, t: rt });
    else {
      const sp = projectPoint(x, 3.8, z, viewProj, w, h);
      if (sp && Math.hypot(sp.sx - px, sp.sy - py) <= 20) {
        considerDyn({ type: 'signal', index: i, t: sp.cw });
      }
    }
  }

  // Pedestrians [x, y, z, yaw, phase, hue, flags, id]
  for (let i = 0; i < sim.pedCount; i++) {
    const o = i * PED_STRIDE;
    const x = sim.peds[o], y = sim.peds[o + 1], z = sim.peds[o + 2];
    const sp = projectPoint(x, y + 1.0, z, viewProj, w, h);
    if (sp && Math.hypot(sp.sx - px, sp.sy - py) <= 16) {
      considerDyn({ type: 'ped', index: i, t: sp.cw });
    }
  }

  // Buildings [x, z, w, d, h, style, hue, win_seed, spire_h, neon_mask, chunk_id, id]
  let bestBldg = null;
  for (let i = 0; i < sim.buildingCount; i++) {
    const o = i * BUILDING_STRIDE;
    const x = sim.buildings[o], z = sim.buildings[o + 1];
    const hw = Math.max(0.5, (sim.buildings[o + 2] || 4) * 0.5);
    const hd = Math.max(0.5, (sim.buildings[o + 3] || 4) * 0.5);
    const hgt = Math.max(1.0, sim.buildings[o + 4] || 8);
    const t = rayBoxHit(ro, rd, [x - hw, 0, z - hd], [x + hw, hgt, z + hd]);
    if (t > 0 && (!bestBldg || t < bestBldg.t)) {
      bestBldg = { type: 'building', index: i, t };
    }
  }

  // Prefer dynamic entities when in front of (or slightly inside) buildings
  if (bestDyn && (!bestBldg || bestDyn.t <= bestBldg.t + 4.0)) {
    return { type: bestDyn.type, index: bestDyn.index };
  }
  if (bestBldg) {
    return { type: 'building', index: bestBldg.index };
  }

  // Ground road plane (y = 0)
  const hitLimit = Math.max(HALF_CITY, PAN_LIMIT);
  if (rd[1] < -0.001) {
    const t = -ro[1] / rd[1];
    if (t > 0.2 && t < 4200) {
      const hx = clamp(ro[0] + rd[0] * t, -hitLimit, hitLimit);
      const hz = clamp(ro[2] + rd[2] * t, -hitLimit, hitLimit);
      return { type: 'road', index: 0, hitPos: [hx, 0, hz] };
    }
  }
  return null;
}

function rayGroundXZ(canvas, clientX, clientY, invViewProj) {
  const { ro, rd } = unprojectRay(canvas, clientX, clientY, invViewProj);
  if (rd[1] >= -0.001) return null;
  const t = -ro[1] / rd[1];
  if (t <= 0.2 || t > 4200) return null;
  return [ro[0] + rd[0] * t, ro[2] + rd[2] * t];
}

function getEntityAnchor(sim, sel) {
  if (!sel) return null;
  switch (sel.type) {
    case 'building': {
      const i = sel.index;
      if (i < 0 || i >= sim.buildingCount) return null;
      const o = i * BUILDING_STRIDE;
      const styleIdx = Math.round(sim.buildings[o + 5] || 0);
      const styleName = safeEnum(getBuildingStyles(), styleIdx, `STYLE ${styleIdx}`);
      const id = Math.round(sim.buildings[o + 11] || i);
      return { pos: [sim.buildings[o], (sim.buildings[o + 4] || 10) * 0.65, sim.buildings[o + 1]], label: `BLDG #${id} · ${styleName}`, id };
    }
    case 'signal': {
      const i = sel.index;
      if (i < 0 || i >= sim.signalCount) return null;
      const o = i * SIGNAL_STRIDE;
      const id = Math.round(sim.signals[o + 7] || i);
      return { pos: [sim.signals[o], 3.8, sim.signals[o + 1]], label: `SIG #${id}`, id };
    }
    case 'car': {
      const i = sel.index;
      if (i < 0 || i >= sim.carCount) return null;
      const o = i * CAR_STRIDE;
      const kindCode = Math.round(sim.cars[o + 7] || 0);
      const kindName = safeEnum(getCarKinds(), kindCode, `KIND_${kindCode}`);
      const siren = (sim.cars[o + 10] || 0) > 0.5;
      const id = Math.round(sim.cars[o + 11] || i);
      return { pos: [sim.cars[o], sim.cars[o + 1] + 1.1, sim.cars[o + 2]], label: `CAR #${id} · ${kindName}${siren ? ' · SIREN' : ''}`, id };
    }
    case 'flyer': {
      const i = sel.index;
      if (i < 0 || i >= sim.flyerCount) return null;
      const o = i * FLYER_STRIDE;
      const rawLevel = sim.flyers[o + 7] || 0;
      const kindCode = Math.round(sim.flyers[o + 8] || 0);
      const kindName = safeEnum(getFlyerKinds(), kindCode, `FLYER_${kindCode}`);
      const thrust = sim.flyers[o + 10] || 0;
      const isVtol = rawLevel >= 2.5 || thrust > 1.2;
      const levelTag = isVtol ? 'VTOL' : `L${clamp(Math.round(rawLevel), 0, 2) + 1}`;
      const id = Math.round(sim.flyers[o + 11] || i);
      return { pos: [sim.flyers[o], sim.flyers[o + 1], sim.flyers[o + 2]], label: `FLYER #${id} · ${kindName} · ${levelTag}`, id };
    }
    case 'ped': {
      const i = sel.index;
      if (i < 0 || i >= sim.pedCount) return null;
      const o = i * PED_STRIDE;
      const flags = sim.peds[o + 6] || 0;
      const stateIdx = Math.floor(((flags % 16) + 16) % 16);
      const stateName = safeEnum(getPedStates(), stateIdx, `STATE_${stateIdx}`);
      const umb = flags >= 16.0;
      const id = Math.round(sim.peds[o + 7] || i);
      return { pos: [sim.peds[o], sim.peds[o + 1] + 1.0, sim.peds[o + 2]], label: `PED #${id} · ${stateName}${umb ? ' · UMB' : ''}`, id };
    }
    case 'road':
      return sel.hitPos ? { pos: [sel.hitPos[0], 0.3, sel.hitPos[2]], label: 'ROAD', id: -1 } : null;
    default:
      return null;
  }
}

// ── Boot ─────────────────────────────────────────────────────────────────────

async function boot() {
  const canvas = /** @type {HTMLCanvasElement | null} */ (document.getElementById('neon-canvas'));
  const banner = document.getElementById('status-banner');
  const setBanner = (msg, isErr = false) => {
    if (!banner) return;
    banner.textContent = msg;
    banner.classList.toggle('error', isErr);
    banner.classList.toggle('hidden', !msg);
  };

  if (!canvas) return;
  if (!navigator.gpu) {
    setBanner('WebGPU is required for Neon City. Open in a WebGPU-capable browser (Chrome, Edge, Arc, Safari 26+).', true);
    return;
  }

  setBanner('Loading pure-Blood WASM & WebGPU city shaders…');
  let sim;
  let renderer;
  try {
    const [wasmMod, gpu] = await Promise.all([
      NeonCityWasm.load('/neoncity.wasm'),
      (async () => {
        const r = new NeonCityWebGPURenderer(canvas);
        await r.init();
        return r;
      })(),
    ]);
    sim = wasmMod;
    renderer = gpu;
    sim.open(DEFAULT_SEED);
    setBanner('');
  } catch (err) {
    console.error(err);
    setBanner(`Startup failed: ${err && err.message ? err.message : String(err)}`, true);
    return;
  }

  const cam = new IsoCamera(sim.layout);
  const audio = new NeonAudioEngine({ muted: false, volume: 0.68 });

  const state = {
    paused: false,
    rainOn: true,
    rushHour: false,
    neonIntensity: 1.0,
    speedMul: 1.0,
    lodOverride: -1, // -1 = Auto, 0..3 = manual override
    activeLodTier: 1,
    activeViewRadius: 440,
    activeLayerMask: LOD_LAYER_MASKS[1],
    activePreset: 'downtown',
    followOn: false,
    debugOpen: false,
    inspectSel: null,
    simAccum: 0,
    lastStatusPoll: 0,
    lastVpSig: '',
  };

  const applyParams = () => {
    sim.setParams(state.rainOn, state.rushHour, state.neonIntensity, state.speedMul);
  };
  applyParams();

  // Compute LOD tier + viewRadius from camera distance (or manual override)
  const resolveLod = () => {
    if (state.lodOverride >= 0 && state.lodOverride <= 3) {
      return { tier: state.lodOverride, radius: LOD_VIEW_RADIUS[state.lodOverride] };
    }
    const d = cam.dist;
    if (d < 195) return { tier: 0, radius: LOD_VIEW_RADIUS[0] };
    if (d < 450) return { tier: 1, radius: LOD_VIEW_RADIUS[1] };
    if (d < 900) return { tier: 2, radius: LOD_VIEW_RADIUS[2] };
    return { tier: 3, radius: LOD_VIEW_RADIUS[3] };
  };

  // UI refs
  const statLod = document.getElementById('stat-lod');
  const statChunks = document.getElementById('stat-chunks');
  const statVis = document.getElementById('stat-vis');
  const statFps = document.getElementById('stat-fps');
  const statEcs = document.getElementById('stat-ecs');
  const btnAudio = document.getElementById('btn-audio');
  const btnRain = document.getElementById('btn-rain');
  const btnRush = document.getElementById('btn-rush');
  const btnSurge = document.getElementById('btn-surge');
  const btnFollow = document.getElementById('btn-follow');
  const btnPause = document.getElementById('btn-pause');
  const btnNewCity = document.getElementById('btn-new-city');
  const btnSeed = document.getElementById('btn-seed');
  const btnDebug = document.getElementById('btn-debug');
  const btnToggleBar = document.getElementById('btn-toggle-bar');
  const hudBar = document.getElementById('hud-bar');
  const hintPill = document.getElementById('hint-pill');
  const followBadge = document.getElementById('follow-badge');
  const reticleEl = document.getElementById('inspect-reticle');
  const reticleLbl = reticleEl ? reticleEl.querySelector('.ret-lbl') : null;
  const debugPanelEl = document.getElementById('debug-panel');
  const debugResizer = document.getElementById('debug-resizer');
  const presetBtns = Array.from(document.querySelectorAll('[data-preset]'));
  const lodBtns = Array.from(document.querySelectorAll('[data-lod]'));

  let cachedStatus = sim.scriptReadStatus();

  const ecsBridge = createWasmEcsBridge({
    exports: sim.e,
    getHandle: () => sim.handle,
    prefix: 'neon_',
    onMutated: () => {
      try {
        sim.pullFrame(true);
        state.rainOn = sim.telemetry[12] > 0.5;
        state.rushHour = sim.telemetry[19] > 0.5;
        if (sim.telemetry[20] < 0.5 && Number.isFinite(sim.telemetry[13])) {
          state.neonIntensity = sim.telemetry[13];
        }
        syncButtons();
      } catch {}
    },
  });

  const debugPanel = debugPanelEl
    ? new NeonDebugPanel({
        containerEl: debugPanelEl,
        ecsBridge,
        onScriptToggle: (slotId, enabled) => {
          const ok = sim.scriptSetEnabled(slotId, enabled);
          cachedStatus = sim.scriptReadStatus();
          if (cachedStatus) debugPanel.updateScriptStatus(cachedStatus);
          return { ok, status: cachedStatus };
        },
        onScriptUpsert: (slotId, enabled, src) => {
          const ok = sim.scriptUpsert(slotId, enabled, src);
          cachedStatus = sim.scriptReadStatus();
          if (cachedStatus) debugPanel.updateScriptStatus(cachedStatus);
          return { ok, status: cachedStatus };
        },
        onScriptReadSource: (slotId) => sim.scriptReadSource(slotId),
        onRequestStatus: () => {
          cachedStatus = sim.scriptReadStatus();
          return cachedStatus;
        },
        onSelectionChange: (sel) => {
          state.inspectSel = sel;
        },
        onClose: () => setDebugOpen(false),
        onResize: () => renderer.resize(),
      })
    : null;

  const syncAudioButton = () => {
    if (!btnAudio) return;
    const muted = audio.isMuted();
    btnAudio.classList.toggle('muted', muted);
    btnAudio.setAttribute('aria-pressed', muted ? 'false' : 'true');
    btnAudio.title = muted ? 'Unmute city audio (M)' : 'Mute city audio (M)';
  };

  const formatSeedTag = (seed) => {
    const s = typeof seed === 'bigint' ? seed : BigInt(seed || 0);
    return `#${(s & 0xffffn).toString(16).toUpperCase().padStart(4, '0')}`;
  };

  const syncSeedButton = () => {
    if (!btnSeed) return;
    btnSeed.textContent = formatSeedTag(sim.currentSeed);
    btnSeed.title = `Seed 0x${sim.currentSeed.toString(16).toUpperCase()} — click to enter custom seed`;
  };

  const generateCity = (customSeed) => {
    let nextSeed = customSeed;
    if (typeof nextSeed !== 'bigint' || nextSeed <= 0n) {
      const hi = BigInt(Math.floor(Math.random() * 0xffffff));
      const lo = BigInt(Math.floor(Math.random() * 0xffffff));
      nextSeed = ((hi << 24n) | lo) || 1n;
    }
    state.followOn = false;
    state.inspectSel = null;
    debugPanel?.setSelection(null);
    sim.reset(nextSeed);
    state.lastVpSig = '';
    cam.applyPreset(state.activePreset, sim.layout);
    cachedStatus = sim.scriptReadStatus();
    if (cachedStatus) debugPanel?.updateScriptStatus(cachedStatus);
    syncSeedButton();
    syncButtons();
  };

  const updateHint = () => {
    if (!hintPill) return;
    const clickAction = state.debugOpen ? 'Click object inspect' : 'Click intersection toggle signal';
    hintPill.textContent = `Drag orbit · Right-drag / WASD pan · Q/E rotate · Scroll zoom · ${clickAction} · N new city · Space surge · P pause · M audio · G debug`;
  };

  const syncButtons = () => {
    if (btnRain) btnRain.classList.toggle('active', state.rainOn);
    if (btnRush) btnRush.classList.toggle('active', state.rushHour);
    if (btnFollow) btnFollow.classList.toggle('active', state.followOn);
    if (btnPause) btnPause.textContent = state.paused ? 'Play' : 'Pause';
    if (btnDebug) btnDebug.classList.toggle('active', state.debugOpen);
    for (const b of presetBtns) {
      b.classList.toggle('active', b.getAttribute('data-preset') === state.activePreset);
    }
    for (const b of lodBtns) {
      const val = Number(b.getAttribute('data-lod'));
      b.classList.toggle('active', val === state.lodOverride);
    }
    if (followBadge) followBadge.classList.toggle('hidden', !state.followOn);
    syncAudioButton();
    updateHint();
  };

  const setDebugOpen = (open) => {
    state.debugOpen = Boolean(open);
    document.body.classList.toggle('debug-open', state.debugOpen);
    if (debugPanelEl) debugPanelEl.classList.toggle('open', state.debugOpen);
    if (debugPanel) {
      debugPanel.setOpen(state.debugOpen);
      if (state.debugOpen) {
        cachedStatus = sim.scriptReadStatus();
        if (cachedStatus) debugPanel.updateScriptStatus(cachedStatus);
      }
    }
    if (!state.debugOpen && reticleEl) reticleEl.classList.add('hidden');
    renderer.resize();
    syncButtons();
  };

  const ensureFollowTarget = () => {
    const sel = state.inspectSel;
    if (sel && (sel.type === 'car' || sel.type === 'flyer' || sel.type === 'ped')) return sel;
    if (sim.carCount > 0) {
      let bestI = 0;
      let bestD2 = Infinity;
      for (let i = 0; i < sim.carCount; i++) {
        const o = i * CAR_STRIDE;
        const d2 = (sim.cars[o] - cam.target[0]) ** 2 + (sim.cars[o + 2] - cam.target[2]) ** 2;
        if (d2 < bestD2) { bestD2 = d2; bestI = i; }
      }
      const next = { type: 'car', index: bestI };
      state.inspectSel = next;
      debugPanel?.setSelection(next);
      return next;
    }
    if (sim.flyerCount > 0) {
      const next = { type: 'flyer', index: 0 };
      state.inspectSel = next;
      debugPanel?.setSelection(next);
      return next;
    }
    return null;
  };

  // Resizable bottom debug stripe drag handle
  if (debugResizer) {
    let dragging = false;
    debugResizer.addEventListener('pointerdown', (e) => {
      dragging = true;
      debugResizer.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });
    debugResizer.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const maxH = Math.max(220, Math.floor(window.innerHeight * 0.76));
      const h = clamp(window.innerHeight - e.clientY, 150, maxH);
      document.documentElement.style.setProperty('--debug-h', `${Math.round(h)}px`);
      renderer.resize();
    });
    const endDrag = () => { dragging = false; };
    debugResizer.addEventListener('pointerup', endDrag);
    debugResizer.addEventListener('pointercancel', endDrag);
  }

  // Control handlers
  btnAudio?.addEventListener('click', () => {
    audio.unlock();
    audio.setMuted(!audio.isMuted());
    syncAudioButton();
  });
  btnRain?.addEventListener('click', () => {
    audio.unlock();
    state.rainOn = !state.rainOn;
    applyParams();
    syncButtons();
  });
  btnRush?.addEventListener('click', () => {
    audio.unlock();
    state.rushHour = !state.rushHour;
    applyParams();
    syncButtons();
  });
  btnSurge?.addEventListener('click', () => {
    audio.unlock();
    sim.triggerSurge();
  });
  btnFollow?.addEventListener('click', () => {
    audio.unlock();
    state.followOn = !state.followOn;
    if (state.followOn) {
      ensureFollowTarget();
      cam.wantDist = clamp(cam.wantDist, 28, 120);
    }
    syncButtons();
  });
  btnPause?.addEventListener('click', () => {
    audio.unlock();
    state.paused = !state.paused;
    syncButtons();
  });
  btnNewCity?.addEventListener('click', () => {
    audio.unlock();
    generateCity();
  });
  btnSeed?.addEventListener('click', () => {
    audio.unlock();
    const cur = `0x${sim.currentSeed.toString(16).toUpperCase()}`;
    const raw = window.prompt('Enter city seed (hex like 0xCAFE1234 or decimal):', cur);
    if (!raw) return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    try {
      const parsed = BigInt(trimmed);
      if (parsed > 0n) generateCity(parsed);
    } catch {
      let hash = 0x811c9dc5n;
      for (let i = 0; i < trimmed.length; i += 1) {
        hash ^= BigInt(trimmed.charCodeAt(i));
        hash = (hash * 0x01000193n) & 0xffffffffffffffffn;
      }
      generateCity(hash || 1n);
    }
  });
  btnDebug?.addEventListener('click', () => {
    audio.unlock();
    setDebugOpen(!state.debugOpen);
  });
  btnToggleBar?.addEventListener('click', () => {
    hudBar?.classList.toggle('collapsed');
  });

  for (const btn of presetBtns) {
    btn.addEventListener('click', () => {
      audio.unlock();
      state.followOn = false;
      const p = btn.getAttribute('data-preset') || 'downtown';
      state.activePreset = p;
      cam.applyPreset(p, sim.layout);
      syncButtons();
    });
  }

  for (const btn of lodBtns) {
    btn.addEventListener('click', () => {
      audio.unlock();
      const val = Number(btn.getAttribute('data-lod'));
      state.lodOverride = Number.isFinite(val) ? val : -1;
      state.lastVpSig = '';
      syncButtons();
    });
  }

  syncSeedButton();
  syncButtons();

  // Pointer & touch camera controls
  const pointers = new Map();
  let lastPinchDist = 0;
  let lastViewProj = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
  let lastInvViewProj = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    audio.unlock();
    canvas.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, moved: 0, button: e.button, shiftKey: e.shiftKey });
    if (pointers.size === 2) {
      const [a, b] = Array.from(pointers.values());
      lastPinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    prev.x = e.clientX;
    prev.y = e.clientY;
    prev.moved += Math.hypot(dx, dy);
    if (pointers.size === 1) {
      if (prev.button === 2 || prev.shiftKey) state.followOn = false;
      cam.onDrag(dx, dy, prev.button, prev.shiftKey);
      if (prev.button === 2 || prev.shiftKey) syncButtons();
    } else if (pointers.size === 2) {
      const [a, b] = Array.from(pointers.values());
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (lastPinchDist > 0) {
        cam.onWheel((lastPinchDist - d) * 3.0);
      }
      lastPinchDist = d;
    }
  });
  const endPointer = (e) => {
    const prev = pointers.get(e.pointerId);
    if (prev && prev.button === 0 && prev.moved < 6) {
      if (state.debugOpen && debugPanel) {
        const picked = pickCityObject(canvas, sim, e.clientX, e.clientY, lastViewProj, lastInvViewProj);
        if (picked) {
          state.inspectSel = picked;
          debugPanel.setSelection(picked);
          debugPanel.setViewMode('ecs');
        }
      } else {
        const xz = rayGroundXZ(canvas, e.clientX, e.clientY, lastInvViewProj);
        if (xz) {
          sim.toggleSignal(xz[0], xz[1]);
        }
      }
    }
    pointers.delete(e.pointerId);
    if (pointers.size < 2) lastPinchDist = 0;
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    audio.unlock();
    cam.onWheel(e.deltaY);
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    audio.unlock();
    cam.keys.add(e.code);
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code) && state.followOn) {
      state.followOn = false;
      syncButtons();
    }
    if (e.code === 'KeyR') {
      state.followOn = false;
      state.activePreset = 'downtown';
      cam.applyPreset('downtown', sim.layout);
      syncButtons();
    }
    if (e.code === 'KeyN') {
      generateCity();
    }
    if (e.code === 'Digit1') { state.followOn = false; state.activePreset = 'street'; cam.applyPreset('street', sim.layout); syncButtons(); }
    if (e.code === 'Digit2') { state.followOn = false; state.activePreset = 'downtown'; cam.applyPreset('downtown', sim.layout); syncButtons(); }
    if (e.code === 'Digit3') { state.followOn = false; state.activePreset = 'skyline'; cam.applyPreset('skyline', sim.layout); syncButtons(); }
    if (e.code === 'Digit4') { state.followOn = false; state.activePreset = 'metropolis'; cam.applyPreset('metropolis', sim.layout); syncButtons(); }
    if (e.code === 'KeyP') { state.paused = !state.paused; syncButtons(); }
    if (e.code === 'KeyM') { audio.setMuted(!audio.isMuted()); syncAudioButton(); }
    if (e.code === 'KeyG' || e.code === 'Backquote') { setDebugOpen(!state.debugOpen); }
    if (e.code === 'KeyF') {
      state.followOn = !state.followOn;
      if (state.followOn) { ensureFollowTarget(); cam.wantDist = clamp(cam.wantDist, 28, 120); }
      syncButtons();
    }
    if (e.code === 'KeyL') {
      state.lodOverride = state.lodOverride >= 3 ? -1 : state.lodOverride + 1;
      state.lastVpSig = '';
      syncButtons();
    }
    if (e.code === 'Space') {
      e.preventDefault();
      sim.triggerSurge();
    }
  });
  window.addEventListener('keyup', (e) => cam.keys.delete(e.code));
  window.addEventListener('blur', () => cam.keys.clear());

  let lastNow = performance.now();
  let fpsFrames = 0;
  let fpsClock = 0;
  let ecsMsSmooth = 0;
  let rafId = 0;

  const frame = (now) => {
    rafId = requestAnimationFrame(frame);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) * 0.001));
    lastNow = now;

    // Follow selected car / flyer / ped smoothly
    if (state.followOn) {
      const sel = ensureFollowTarget();
      const anchor = sel ? getEntityAnchor(sim, sel) : null;
      if (anchor) {
        cam.wantTarget[0] = anchor.pos[0];
        cam.wantTarget[1] = anchor.pos[1];
        cam.wantTarget[2] = anchor.pos[2];
        if (followBadge) {
          followBadge.textContent = `FOLLOW · ${anchor.label} · (${anchor.pos[0].toFixed(1)}, ${anchor.pos[1].toFixed(1)}, ${anchor.pos[2].toFixed(1)})`;
        }
      }
    }

    cam.update(dt);
    const aspect = (canvas.clientWidth || window.innerWidth) / Math.max(1, canvas.clientHeight || window.innerHeight);
    const { view, proj, viewProj, invViewProj, fwd, right } = cam.matrices(aspect);
    lastViewProj = viewProj;
    lastInvViewProj = invViewProj;

    // Dynamic camera-scale LOD offloading viewport push
    const lod = resolveLod();
    state.activeLodTier = lod.tier;
    state.activeViewRadius = lod.radius;
    state.activeLayerMask = LOD_LAYER_MASKS[lod.tier] || 63;

    const fx = cam.target[0];
    const fz = cam.target[2];
    const vpSig = `${Math.round(fx)}:${Math.round(fz)}:${lod.radius}:${lod.tier}`;
    if (vpSig !== state.lastVpSig) {
      state.lastVpSig = vpSig;
      sim.setViewport(fx, fz, lod.radius, lod.tier);
    }

    // Step pure-Blood ECS simulation at fixed 60 Hz
    if (!state.paused) {
      const t0 = performance.now();
      state.simAccum += dt;
      const steps = Math.min(3, Math.floor(state.simAccum / (1 / 60)));
      if (steps > 0) {
        state.simAccum -= steps * (1 / 60);
        sim.step(steps);
        sim.pullFrame(false);
      }
      const ecsMs = performance.now() - t0;
      ecsMsSmooth = ecsMsSmooth === 0 ? ecsMs : ecsMsSmooth * 0.9 + ecsMs * 0.1;
    }

    // Spatial Web Audio 3D HRTF update
    sim.setListener(cam.pos[0], cam.pos[1], cam.pos[2]);
    audio.updateListener(cam.pos, fwd, [0, 1, 0]);
    audio.updateAmbient(sim.telemetry, cam.pos, dt, state.paused, {
      rainOn: state.rainOn,
      rushHour: state.rushHour,
      neonIntensity: state.neonIntensity,
    });
    const cues = sim.drainAudioCues();
    if (cues.length > 0) {
      audio.playEcsCues(cues, cam.pos, right, state.paused);
    }

    // Render city diorama
    const focusAnchor = state.inspectSel ? getEntityAnchor(sim, state.inspectSel) : null;
    renderer.render({
      viewProj,
      invViewProj,
      camPos: cam.pos,
      time: now * 0.001,
      buildings: sim.buildings,
      buildingCount: sim.buildingCount,
      buildingsRev: sim.cityGen * 1000000 + sim.buildingsRev,
      signals: sim.signals,
      signalCount: sim.signalCount,
      cars: sim.cars,
      carCount: sim.carCount,
      flyers: sim.flyers,
      flyerCount: sim.flyerCount,
      peds: sim.peds,
      pedCount: sim.pedCount,
      telemetry: sim.telemetry,
      layout: sim.layout,
      focusEntity: focusAnchor ? { pos: focusAnchor.pos, id: focusAnchor.id } : null,
      rain: state.rainOn ? 1.0 : 0.0,
      rushHour: state.rushHour ? 1.0 : 0.0,
      neonIntensity: state.neonIntensity,
      blackout: sim.telemetry[20] > 0.5 ? 1.0 : 0.0,
      lodTier: state.activeLodTier,
      simTime: sim.telemetry[14] || (now * 0.001),
    });

    // Debug panel & projected inspect reticle
    if (debugPanel && state.debugOpen) {
      if (now - state.lastStatusPoll >= 260) {
        state.lastStatusPoll = now;
        cachedStatus = sim.scriptReadStatus();
        if (cachedStatus) debugPanel.updateScriptStatus(cachedStatus);
      }
      debugPanel.update({
        telemetry: sim.telemetry,
        buildings: sim.buildings,
        buildingCount: sim.buildingCount,
        signals: sim.signals,
        signalCount: sim.signalCount,
        cars: sim.cars,
        carCount: sim.carCount,
        flyers: sim.flyers,
        flyerCount: sim.flyerCount,
        peds: sim.peds,
        pedCount: sim.pedCount,
        chunkMaskLo: sim.chunkMaskLo,
        chunkMaskHi: sim.chunkMaskHi,
        layerMask: state.activeLayerMask,
        lodTier: state.activeLodTier,
        viewRadius: state.activeViewRadius,
        focusX: fx,
        focusZ: fz,
        rainOn: state.rainOn,
        rushHour: state.rushHour,
        neonIntensity: state.neonIntensity,
        speedMul: state.speedMul,
        camPos: cam.pos,
        ecsMs: ecsMsSmooth,
        recentCues: audio.getRecentCues(),
        status: cachedStatus,
      });

      if (reticleEl && reticleLbl) {
        const anchor = getEntityAnchor(sim, state.inspectSel);
        if (anchor) {
          const rect = canvas.getBoundingClientRect();
          const projPt = projectPoint(anchor.pos[0], anchor.pos[1], anchor.pos[2], viewProj, rect.width, rect.height);
          if (projPt && projPt.sx >= -32 && projPt.sx <= rect.width + 32 && projPt.sy >= -32 && projPt.sy <= rect.height + 32) {
            reticleEl.style.transform = `translate3d(${projPt.sx.toFixed(1)}px, ${projPt.sy.toFixed(1)}px, 0)`;
            reticleLbl.textContent = anchor.label;
            reticleEl.classList.remove('hidden');
          } else {
            reticleEl.classList.add('hidden');
          }
        } else {
          reticleEl.classList.add('hidden');
        }
      }
    } else if (reticleEl) {
      reticleEl.classList.add('hidden');
    }

    // Top-right stats pill
    fpsFrames++;
    fpsClock += dt;
    if (fpsClock >= 0.42) {
      const fps = Math.round(fpsFrames / fpsClock);
      const activeChunks = popcount32(sim.chunkMaskLo) + popcount32(sim.chunkMaskHi);
      const vis = sim.buildingCount + sim.signalCount + sim.carCount + sim.flyerCount + sim.pedCount;
      if (statLod) statLod.textContent = `L${state.activeLodTier} ${safeLodName(state.activeLodTier)}`;
      if (statChunks) statChunks.textContent = `${activeChunks}/64`;
      if (statVis) statVis.textContent = `${vis}`;
      if (statFps) statFps.textContent = `${fps}`;
      if (statEcs) statEcs.textContent = `${ecsMsSmooth.toFixed(1)}ms`;
      fpsFrames = 0;
      fpsClock = 0;
    }
  };

  rafId = requestAnimationFrame(frame);

  window.addEventListener('beforeunload', () => {
    cancelAnimationFrame(rafId);
    try { debugPanel?.dispose(); } catch {}
    try { audio.dispose(); } catch {}
    try { renderer.dispose(); } catch {}
    try { sim.close(); } catch {}
  });
}

boot();
