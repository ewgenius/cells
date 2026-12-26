// Flock 3D — Zero-import WASM client + Free 3D Camera + UI controller

import { BIRD_STRIDE, TREE_SEG_STRIDE, TELEMETRY_LEN, FISH_STRIDE, FISHER_LEN, BOAT_POS, BOAT_YAW, islandHeight, FlockWebGPURenderer } from './flock_webgpu.js';
import { FlockAudioEngine } from './flock_audio.js';
import { FlockDebugPanel } from './flock_debug_panel.js';
import { createWasmEcsBridge } from './ecs_explorer.js';

const MODE_MURMURATION = 0;
const MODE_ROOST = 1;
const DEFAULT_BIRDS = 1600;
const DEFAULT_SEED = 0xF10CB12D20260001n;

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
  inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10];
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

class FlockWasm {
  constructor(exports) {
    this.e = exports;
    this.handle = 0n;
    this.countsBuf = new WasmBuffer(exports);
    this.birdsBuf = new WasmBuffer(exports);
    this.treesBuf = new WasmBuffer(exports);
    this.telBuf = new WasmBuffer(exports);
    this.fishBuf = new WasmBuffer(exports);
    this.fisherBuf = new WasmBuffer(exports);
    this.scriptBuf = new WasmBuffer(exports);
    this.audioCueBuf = new WasmBuffer(exports);
    this._utf8Enc = new TextEncoder();
    this._utf8Dec = new TextDecoder();
    this.birds = new Float32Array(0);
    this.trees = new Float32Array(0);
    this.telemetry = new Float32Array(TELEMETRY_LEN);
    this.fish = new Float32Array(0);
    this.fisher = new Float32Array(FISHER_LEN);
    this.birdCount = 0;
    this.treeSegCount = 0;
    this.fishCount = 0;
    this.treeVersion = 0;
  }

  static async load(url = '/flock.wasm') {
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
    return new FlockWasm(e);
  }

  open(seed, count) {
    this.handle = BigInt(this.e.flock_open(BigInt(seed), count >>> 0));
    if (this.handle === 0n) throw new Error('flock_open returned null handle');
    this.pullFrame(true);
  }

  reset(count) {
    this.e.flock_reset(this.handle, count >>> 0);
    this.pullFrame(true);
  }

  step(steps) {
    this.e.flock_step(this.handle, steps >>> 0);
  }

  setParams(mode, sep, align, coh, speedMul, hawkOn) {
    this.e.flock_set_params(this.handle, mode >>> 0, sep, align, coh, speedMul, hawkOn ? 1 : 0);
  }

  triggerBurst() {
    this.e.flock_trigger_burst(this.handle);
  }

  setHawkPose(manual, x, y, z, vx, vy, vz) {
    if (typeof this.e.flock_set_hawk_pose !== 'function' || this.handle === 0n) return;
    this.e.flock_set_hawk_pose(this.handle, manual ? 1 : 0, x, y, z, vx, vy, vz);
  }

  setListener(x, y, z) {
    if (typeof this.e.flock_set_listener !== 'function' || this.handle === 0n) return;
    this.e.flock_set_listener(this.handle, x, y, z);
  }

  pullFrame(forceTrees = false) {
    const cv = this.countsBuf.u32View(5);
    this.e.flock_frame_counts(this.handle, this.countsBuf.ptr, 5);
    const nb = cv[0] >>> 0;
    const nt = cv[1] >>> 0;
    const ntel = cv[2] >>> 0;
    const nfish = cv[3] >>> 0;
    const nfisher = cv[4] >>> 0;

    if (nb > 0) {
      const bv = this.birdsBuf.f32View(nb);
      this.e.flock_read_birds(this.handle, this.birdsBuf.ptr, nb);
      if (this.birds.length !== nb) this.birds = new Float32Array(nb);
      this.birds.set(bv.subarray(0, nb));
      this.birdCount = Math.floor(nb / BIRD_STRIDE);
    } else {
      this.birdCount = 0;
    }

    if (nt > 0 && (forceTrees || this.trees.length !== nt)) {
      const tv = this.treesBuf.f32View(nt);
      this.e.flock_read_trees(this.handle, this.treesBuf.ptr, nt);
      if (this.trees.length !== nt) this.trees = new Float32Array(nt);
      this.trees.set(tv.subarray(0, nt));
      this.treeSegCount = Math.floor(nt / TREE_SEG_STRIDE);
      this.treeVersion++;
    }

    if (ntel > 0) {
      const xv = this.telBuf.f32View(ntel);
      this.e.flock_read_telemetry(this.handle, this.telBuf.ptr, ntel);
      this.telemetry.set(xv.subarray(0, Math.min(ntel, TELEMETRY_LEN)));
    }

    if (nfish > 0 && typeof this.e.flock_read_fish === 'function') {
      const fv = this.fishBuf.f32View(nfish);
      this.e.flock_read_fish(this.handle, this.fishBuf.ptr, nfish);
      if (this.fish.length !== nfish) this.fish = new Float32Array(nfish);
      this.fish.set(fv.subarray(0, nfish));
      this.fishCount = Math.floor(nfish / FISH_STRIDE);
    } else {
      this.fishCount = 0;
    }

    if (nfisher > 0 && typeof this.e.flock_read_fisher === 'function') {
      const kv = this.fisherBuf.f32View(nfisher);
      this.e.flock_read_fisher(this.handle, this.fisherBuf.ptr, nfisher);
      this.fisher.set(kv.subarray(0, Math.min(nfisher, FISHER_LEN)));
    }
  }

  _readUtf8(fn, extraArgs = []) {
    const need = fn(this.handle, ...extraArgs, 0, 0) >>> 0;
    if (need === 0) return '';
    const v = this.scriptBuf.u8View(need);
    const read = fn(this.handle, ...extraArgs, this.scriptBuf.ptr, need) >>> 0;
    if (read === 0) return '';
    return this._utf8Dec.decode(new Uint8Array(this.e.memory.buffer, this.scriptBuf.ptr, Math.min(read, need)));
  }

  scriptCount() {
    if (typeof this.e.flock_script_count !== 'function' || this.handle === 0n) return 0;
    return this.e.flock_script_count(this.handle) >>> 0;
  }

  scriptSetEnabled(slotId, enabled) {
    if (typeof this.e.flock_script_set_enabled !== 'function' || this.handle === 0n) return false;
    return (this.e.flock_script_set_enabled(this.handle, slotId >>> 0, enabled ? 1 : 0) >>> 0) === 1;
  }

  scriptUpsert(slotId, enabled, src) {
    if (typeof this.e.flock_script_upsert !== 'function' || this.handle === 0n) return false;
    const bytes = this._utf8Enc.encode(String(src ?? ''));
    const view = this.scriptBuf.u8View(Math.max(bytes.length, 1));
    if (bytes.length > 0) view.set(bytes);
    return (this.e.flock_script_upsert(this.handle, slotId >>> 0, enabled ? 1 : 0, this.scriptBuf.ptr, bytes.length) >>> 0) === 1;
  }

  scriptReadSource(slotId) {
    if (typeof this.e.flock_script_read_source !== 'function' || this.handle === 0n) return '';
    try {
      return this._readUtf8(this.e.flock_script_read_source, [slotId >>> 0]);
    } catch {
      return '';
    }
  }

  scriptReadStatus() {
    if (typeof this.e.flock_script_read_status !== 'function' || this.handle === 0n) return null;
    try {
      const raw = this._readUtf8(this.e.flock_script_read_status, []);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  drainAudioCues() {
    if (typeof this.e.flock_drain_audio_cues !== 'function' || this.handle === 0n) return [];
    const need = this.e.flock_drain_audio_cues(this.handle, 0, 0) >>> 0;
    if (need === 0) return [];
    const view = this.audioCueBuf.f32View(need);
    const read = this.e.flock_drain_audio_cues(this.handle, this.audioCueBuf.ptr, need) >>> 0;
    if (read === 0) return [];
    return Array.from(view.subarray(0, Math.min(read, need)));
  }

  close() {
    if (this.handle !== 0n) {
      this.e.flock_close(this.handle);
      this.handle = 0n;
    }
    this.countsBuf.free();
    this.birdsBuf.free();
    this.treesBuf.free();
    this.telBuf.free();
    this.fishBuf.free();
    this.fisherBuf.free();
    this.scriptBuf.free();
    this.audioCueBuf.free();
  }
}

// ── Free / Orbit 3D Camera ───────────────────────────────────────────────────

const PRESETS = {
  lakefront: {
    pos: [3.5, 7.2, 62.0],
    target: [2.0, 9.6, 2.0],
    yaw: -0.025,
    pitch: 0.042,
    dist: 60.5,
  },
  canopy: {
    pos: [4.5, 6.8, 15.5],
    target: [-1.5, 13.5, -1.5],
    yaw: 0.34,
    pitch: 0.38,
    dist: 18.0,
  },
  boat: {
    pos: [13.5, 3.0, 41.0],
    target: [22.0, 1.3, 31.0],
    yaw: -0.71,
    pitch: -0.14,
    dist: 13.2,
  },
  aerial: {
    pos: [34.0, 32.0, 58.0],
    target: [0.0, 8.5, 4.0],
    yaw: 0.56,
    pitch: -0.39,
    dist: 68.0,
  },
};

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

const WIND_COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

// Global prevailing lakeside wind slowly meandering in direction and gusting in strength
function sampleWind(timeSec) {
  const angle = 0.42 + 0.22 * Math.sin(timeSec * 0.07) + 0.11 * Math.cos(timeSec * 0.13);
  const speed = 5.4 + 1.4 * Math.sin(timeSec * 0.19) + 0.7 * Math.cos(timeSec * 0.37);
  const dirX = Math.cos(angle);
  const dirZ = Math.sin(angle);
  const deg = ((Math.atan2(dirX, -dirZ) * 180) / Math.PI + 360) % 360;
  const compass = WIND_COMPASS[Math.round(deg / 45) % 8];
  return { wx: dirX * speed, wz: dirZ * speed, speed, dirX, dirZ, compass };
}

class FreeCamera {
  constructor() {
    this.mode = 'free'; // 'free' | 'orbit'
    this.pos = [...PRESETS.lakefront.pos];
    this.targetPos = [...PRESETS.lakefront.pos];
    this.yaw = PRESETS.lakefront.yaw;
    this.targetYaw = PRESETS.lakefront.yaw;
    this.pitch = PRESETS.lakefront.pitch;
    this.targetPitch = PRESETS.lakefront.pitch;
    this.orbitCenter = [...PRESETS.lakefront.target];
    this.targetOrbitCenter = [...PRESETS.lakefront.target];
    this.orbitDist = PRESETS.lakefront.dist;
    this.targetOrbitDist = PRESETS.lakefront.dist;
    this.moveSpeed = 14.0;
    this.keys = new Set();
  }

  applyPreset(name) {
    const p = PRESETS[name] || PRESETS.lakefront;
    this.targetPos = [...p.pos];
    this.targetYaw = p.yaw;
    this.targetPitch = p.pitch;
    this.targetOrbitCenter = [...p.target];
    this.targetOrbitDist = p.dist;
  }

  setMode(mode) {
    const next = mode === 'orbit' ? 'orbit' : 'free';
    if (next === this.mode) return;
    if (next === 'orbit') {
      const fwd = this._forwardVec(this.yaw, this.pitch);
      const dist = clamp(Math.hypot(this.pos[0], this.pos[1] - 8.8, this.pos[2]), 8, 65);
      this.targetOrbitDist = dist;
      this.orbitDist = dist;
      this.targetOrbitCenter = [this.pos[0] + fwd[0] * dist, Math.max(1.5, this.pos[1] + fwd[1] * dist), this.pos[2] + fwd[2] * dist];
      this.orbitCenter = [...this.targetOrbitCenter];
    } else {
      this.targetPos = [...this.pos];
    }
    this.mode = next;
  }

  _forwardVec(yaw, pitch) {
    const cp = Math.cos(pitch);
    return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
  }

  onDrag(dx, dy, button = 0) {
    const sens = 0.0052;
    if (this.mode === 'orbit' && button === 2) {
      // Right-drag pans orbit pivot
      const fwd = this._forwardVec(this.targetYaw, this.targetPitch);
      const rx = -fwd[2], rz = fwd[0];
      const rl = Math.hypot(rx, rz) || 1;
      const panScale = this.targetOrbitDist * 0.0018;
      this.targetOrbitCenter[0] -= (rx / rl) * dx * panScale;
      this.targetOrbitCenter[2] -= (rz / rl) * dx * panScale;
      this.targetOrbitCenter[1] = clamp(this.targetOrbitCenter[1] + dy * panScale, 0.8, 30.0);
      return;
    }
    this.targetYaw -= dx * sens;
    this.targetPitch = clamp(this.targetPitch - dy * sens, -1.35, 1.35);
  }

  onWheel(deltaY) {
    if (this.mode === 'orbit') {
      this.targetOrbitDist = clamp(this.targetOrbitDist * Math.exp(deltaY * 0.0012), 5.0, 95.0);
    } else {
      const fwd = this._forwardVec(this.targetYaw, this.targetPitch);
      const step = -deltaY * 0.025;
      this.targetPos[0] += fwd[0] * step;
      this.targetPos[1] = clamp(this.targetPos[1] + fwd[1] * step, 0.8, 55.0);
      this.targetPos[2] += fwd[2] * step;
    }
  }

  update(dt) {
    const k = this.keys;
    const boost = k.has('ShiftLeft') || k.has('ShiftRight') ? 2.6 : 1.0;
    const move = this.moveSpeed * boost * dt;
    let f = 0, r = 0, u = 0;
    if (k.has('KeyW') || k.has('ArrowUp')) f += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) f -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) r += 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) r -= 1;
    if (k.has('KeyE') || k.has('Space')) u += 1;
    if (k.has('KeyQ') || k.has('KeyC')) u -= 1;

    const fwd = this._forwardVec(this.targetYaw, this.targetPitch);
    const rx = -fwd[2], rz = fwd[0];
    const rl = Math.hypot(rx, rz) || 1;
    const rightX = rx / rl, rightZ = rz / rl;

    if (f !== 0 || r !== 0 || u !== 0) {
      const vx = fwd[0] * f + rightX * r;
      const vy = fwd[1] * f + u;
      const vz = fwd[2] * f + rightZ * r;
      if (this.mode === 'orbit') {
        this.targetOrbitCenter[0] = clamp(this.targetOrbitCenter[0] + vx * move, -95, 95);
        this.targetOrbitCenter[1] = clamp(this.targetOrbitCenter[1] + vy * move, 1.0, 48);
        this.targetOrbitCenter[2] = clamp(this.targetOrbitCenter[2] + vz * move, -95, 95);
      } else {
        this.targetPos[0] = clamp(this.targetPos[0] + vx * move, -115, 115);
        this.targetPos[1] = clamp(this.targetPos[1] + vy * move, 0.9, 65);
        this.targetPos[2] = clamp(this.targetPos[2] + vz * move, -105, 105);
      }
    }

    const alpha = 1 - Math.exp(-10.0 * dt);
    this.yaw += (this.targetYaw - this.yaw) * alpha;
    this.pitch += (this.targetPitch - this.pitch) * alpha;
    this.orbitDist += (this.targetOrbitDist - this.orbitDist) * alpha;

    if (this.mode === 'orbit') {
      for (let i = 0; i < 3; i++) {
        this.orbitCenter[i] += (this.targetOrbitCenter[i] - this.orbitCenter[i]) * alpha;
      }
      const cf = this._forwardVec(this.yaw, this.pitch);
      this.pos[0] = this.orbitCenter[0] - cf[0] * this.orbitDist;
      this.pos[1] = Math.max(0.85, this.orbitCenter[1] - cf[1] * this.orbitDist);
      this.pos[2] = this.orbitCenter[2] - cf[2] * this.orbitDist;
    } else {
      for (let i = 0; i < 3; i++) {
        this.pos[i] += (this.targetPos[i] - this.pos[i]) * alpha;
      }
    }
  }

  matrices(aspect) {
    const fwd = this._forwardVec(this.yaw, this.pitch);
    const target = [this.pos[0] + fwd[0] * 10, this.pos[1] + fwd[1] * 10, this.pos[2] + fwd[2] * 10];
    const view = mat4LookAt(this.pos, target, [0, 1, 0]);
    const proj = mat4Perspective((44 * Math.PI) / 180, Math.max(0.1, aspect), 0.25, 420.0);
    const viewProj = mat4Mul(proj, view);
    const invViewProj = mat4Invert(viewProj);
    return { viewProj, invViewProj };
  }
}

// ── Boot ─────────────────────────────────────────────────────────────────────

async function boot() {
  const canvas = /** @type {HTMLCanvasElement | null} */ (document.getElementById('flock-canvas'));
  const banner = document.getElementById('status-banner');
  const setBanner = (msg, isErr = false) => {
    if (!banner) return;
    banner.textContent = msg;
    banner.classList.toggle('error', isErr);
    banner.classList.toggle('hidden', !msg);
  };

  if (!canvas) return;
  if (!navigator.gpu) {
    setBanner('WebGPU is required for Flock 3D. Open in a WebGPU-capable browser (Chrome, Edge, Arc, Safari 26+).', true);
    return;
  }

  setBanner('Loading pure-Blood WASM & WebGPU shaders…');
  let sim;
  let renderer;
  try {
    const [wasmMod, gpu] = await Promise.all([
      FlockWasm.load('/flock.wasm'),
      (async () => {
        const r = new FlockWebGPURenderer(canvas);
        await r.init();
        return r;
      })(),
    ]);
    sim = wasmMod;
    renderer = gpu;
    sim.open(DEFAULT_SEED, DEFAULT_BIRDS);
    setBanner('');
  } catch (err) {
    console.error(err);
    setBanner(`Startup failed: ${err && err.message ? err.message : String(err)}`, true);
    return;
  }

  const cam = new FreeCamera();
  const audio = new FlockAudioEngine({ muted: false, volume: 0.72 });
  const state = {
    paused: false,
    mode: MODE_MURMURATION,
    hawkOn: false,
    birdCount: DEFAULT_BIRDS,
    sep: 2.35,
    align: 1.45,
    coh: 1.05,
    speed: 1.0,
    simAccum: 0,
    ultraGfx: false,
    debugOpen: false,
    inspectSel: null,
    lastStatusPoll: 0,
    camMode: 'free', // 'free' | 'hawk' | 'follow'
    followBirdIdx: -1,
    followDist: 2.05,
    followYawOff: 0.0,
    followPitchOff: 0.16,
    followCamPos: [0, 8, 20],
    followLookPos: [0, 8, 0],
    followBlendReset: true,
    followPrevIdx: -1,
    followPrevPos: [0, 8, 0],
    followVel: [0, 0, 0],
    // Player-piloted hawk state
    hx: -16.0,
    hy: 13.0,
    hz: 18.0,
    hYaw: -0.68,
    hPitch: -0.06,
    hBank: 0.0,
    hSpeed: 13.5,
    hWingPhase: 0.0,
    hWingAmp: 0.72,
    hDiveTuck: 0.0,
    hFov: 48.0,
    hSpeedFx: 0.0,
    hChaseDist: 4.8,
    hLookYawOff: 0.0,
    hLookPitchOff: 0.0,
    hCamPos: [-20, 15, 22],
    hLookPos: [-10, 12, 10],
    hBlendReset: true,
  };

  const applyParams = () => {
    sim.setParams(state.mode, state.sep, state.align, state.coh, state.speed, state.hawkOn);
  };
  applyParams();

  // Bind UI controls
  const statBirds = document.getElementById('stat-birds');
  const statFps = document.getElementById('stat-fps');
  const statEcs = document.getElementById('stat-ecs');
  const btnMurmur = document.getElementById('btn-murmur');
  const btnRoost = document.getElementById('btn-roost');
  const btnBurst = document.getElementById('btn-burst');
  const btnHawk = document.getElementById('btn-hawk');
  const btnPause = document.getElementById('btn-pause');
  const btnCamFree = document.getElementById('btn-cam-free');
  const btnCamHawk = document.getElementById('btn-cam-hawk');
  const btnCamFollow = document.getElementById('btn-cam-follow');
  const hintPill = document.getElementById('hint-pill');
  const followBadge = document.getElementById('follow-badge');
  const reticleEl = document.getElementById('inspect-reticle');
  const reticleLbl = reticleEl ? reticleEl.querySelector('.ret-lbl') : null;
  const rngBirds = /** @type {HTMLInputElement | null} */ (document.getElementById('rng-birds'));
  const lblBirds = document.getElementById('lbl-birds');
  const rngCoh = /** @type {HTMLInputElement | null} */ (document.getElementById('rng-coh'));
  const rngSpeed = /** @type {HTMLInputElement | null} */ (document.getElementById('rng-speed'));
  const btnToggleBar = document.getElementById('btn-toggle-bar');
  const hudBar = document.getElementById('hud-bar');
  const btnAudio = document.getElementById('btn-audio');
  const btnUltra = document.getElementById('btn-ultra');
  const btnDebug = document.getElementById('btn-debug');
  const debugPanelEl = document.getElementById('debug-panel');
  const debugResizer = document.getElementById('debug-resizer');
  let cachedStatus = sim.scriptReadStatus();

  const ecsBridge = createWasmEcsBridge({
    exports: sim.e,
    getHandle: () => sim.handle,
    prefix: 'flock_',
    onMutated: () => {
      try { sim.pullFrame(false); } catch {}
    },
  });

  const debugPanel = debugPanelEl
    ? new FlockDebugPanel({
        containerEl: debugPanelEl,
        ecsBridge,
        onScriptToggle: (slotId, enabled) => {
          const ok = sim.scriptSetEnabled(slotId, enabled);
          cachedStatus = sim.scriptReadStatus();
          if (cachedStatus) debugPanel.updateScriptStatus(cachedStatus);
          return ok;
        },
        onScriptUpsert: (slotId, enabled, src) => {
          const ok = sim.scriptUpsert(slotId, enabled, src);
          cachedStatus = sim.scriptReadStatus();
          if (cachedStatus) debugPanel.updateScriptStatus(cachedStatus);
          return ok;
        },
        onScriptReadSource: (slotId) => sim.scriptReadSource(slotId),
        onRequestStatus: () => {
          cachedStatus = sim.scriptReadStatus();
          return cachedStatus;
        },
        onSelectionChange: (sel) => {
          state.inspectSel = sel;
        },
        onClose: () => {
          setDebugOpen(false);
        },
        onResize: () => {
          renderer.resize();
        },
      })
    : null;

  const syncAudioButton = () => {
    if (!btnAudio) return;
    const muted = audio.isMuted();
    btnAudio.classList.toggle('muted', muted);
    btnAudio.setAttribute('aria-pressed', muted ? 'false' : 'true');
    btnAudio.title = muted ? 'Unmute bird audio (M)' : 'Mute bird audio (M)';
  };

  const setDebugOpen = (open) => {
    state.debugOpen = Boolean(open);
    document.body.classList.toggle('debug-open', state.debugOpen);
    if (debugPanelEl) debugPanelEl.classList.toggle('open', state.debugOpen);
    if (btnUltra) {
      btnUltra.classList.toggle('active', state.ultraGfx);
      btnUltra.setAttribute('aria-pressed', state.ultraGfx ? 'true' : 'false');
    }
    if (btnDebug) btnDebug.classList.toggle('active', state.debugOpen);
    if (debugPanel) {
      debugPanel.setOpen(state.debugOpen);
      if (state.debugOpen) {
        cachedStatus = sim.scriptReadStatus();
        if (cachedStatus) debugPanel.updateScriptStatus(cachedStatus);
      }
    }
    if (!state.debugOpen && reticleEl) {
      reticleEl.classList.add('hidden');
    }
    updateCameraHint();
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

  const BIRD_STATE_LABELS = ['FLYING', 'PERCHED', 'BURST'];

  // Deterministic 9 tree roots matching examples/flock/sim.blood generate_trees
  const TREE_ROOTS = [
    { name: 'West Alder', x: -34.0, z: 1.5 },
    { name: 'West Knoll', x: -26.5, z: -3.4 },
    { name: 'West-Mid Oak', x: -17.2, z: 2.4 },
    { name: 'Center-Left Hero', x: -8.8, z: -1.6 },
    { name: 'Center Tall', x: -1.2, z: 1.1 },
    { name: 'Center-Right Hero', x: 6.6, z: -1.2 },
    { name: 'Back Ridge', x: 2.2, z: -9.8 },
    { name: 'East Knoll', x: 16.8, z: 0.9 },
    { name: 'East Thicket', x: 25.4, z: 3.0 },
  ];

  let cachedTreeVersion = -1;
  let treesMeta = [];
  let treeSegOwner = new Uint8Array(0);

  const rebuildTreeMeta = () => {
    const segCount = sim.treeSegCount;
    const trees = sim.trees;
    cachedTreeVersion = sim.treeVersion;
    treeSegOwner = new Uint8Array(segCount);
    treesMeta = TREE_ROOTS.map((r, i) => ({
      index: i,
      name: r.name,
      rootPos: [r.x, islandHeight(r.x, r.z) - 0.18, r.z],
      segCount: 0,
      canopyTop: 0,
      sumX: 0,
      sumY: 0,
      sumZ: 0,
      center: [r.x, islandHeight(r.x, r.z) + 3.0, r.z],
      radius: 4.5,
    }));
    // Sequential recursive DFS emission in generate_trees puts each tree's trunk segment first
    let owner = 0;
    for (let s = 0; s < segCount; s++) {
      const o = s * TREE_SEG_STRIDE;
      const x0 = trees[o], y0 = trees[o + 1], z0 = trees[o + 2];
      const y1 = trees[o + 5];
      if (s === 0 || trees[o + 3] >= 0.17) {
        let best = owner;
        let bestD2 = Infinity;
        for (let k = owner; k < TREE_ROOTS.length; k++) {
          const dx = x0 - treesMeta[k].rootPos[0];
          const dy = y0 - treesMeta[k].rootPos[1];
          const dz = z0 - treesMeta[k].rootPos[2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestD2 && d2 < 2.25) {
            bestD2 = d2;
            best = k;
          }
        }
        owner = best;
      }
      treeSegOwner[s] = owner;
      const m = treesMeta[owner];
      m.segCount++;
      m.sumX += (x0 + trees[o + 4]) * 0.5;
      m.sumY += (y0 + y1) * 0.5;
      m.sumZ += (z0 + trees[o + 6]) * 0.5;
      if (y1 > m.canopyTop) m.canopyTop = y1;
      if (y0 > m.canopyTop) m.canopyTop = y0;
    }
    for (let k = 0; k < treesMeta.length; k++) {
      const m = treesMeta[k];
      if (m.segCount > 0) {
        m.center = [m.sumX / m.segCount, m.sumY / m.segCount, m.sumZ / m.segCount];
      }
    }
    for (let s = 0; s < segCount; s++) {
      const o = s * TREE_SEG_STRIDE;
      const m = treesMeta[treeSegOwner[s]];
      const dx = trees[o + 4] - m.center[0];
      const dz = trees[o + 6] - m.center[2];
      const r = Math.hypot(dx, dz);
      if (r > m.radius) m.radius = r;
    }
  };

  const unprojectRay = (clientX, clientY, invViewProj) => {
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
    let dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const dl = Math.hypot(dx, dy, dz) || 1;
    return { ro: p0, rd: [dx / dl, dy / dl, dz / dl], px: clientX - rect.left, py: clientY - rect.top, w, h };
  };

  const projectPoint = (x, y, z, viewProj, w, h) => {
    const cw = viewProj[3] * x + viewProj[7] * y + viewProj[11] * z + viewProj[15];
    if (cw <= 0.2) return null;
    const cx = (viewProj[0] * x + viewProj[4] * y + viewProj[8] * z + viewProj[12]) / cw;
    const cy = (viewProj[1] * x + viewProj[5] * y + viewProj[9] * z + viewProj[13]) / cw;
    return { sx: (cx * 0.5 + 0.5) * w, sy: (-cy * 0.5 + 0.5) * h, cw };
  };

  const raySphereHit = (ro, rd, cx, cy, cz, r) => {
    const ox = ro[0] - cx, oy = ro[1] - cy, oz = ro[2] - cz;
    const b = ox * rd[0] + oy * rd[1] + oz * rd[2];
    const c = ox * ox + oy * oy + oz * oz - r * r;
    const disc = b * b - c;
    if (disc < 0) return -1;
    const t = -b - Math.sqrt(disc);
    return t > 0.1 ? t : -1;
  };

  const rayBoxIntersect = (ro, rd, bmin, bmax) => {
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
    return tmin > 0.1 ? tmin : tmax > 0.1 ? tmax : -1;
  };

  const raySegmentDist = (ro, rd, ax, ay, az, bx, by, bz) => {
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const wx = ro[0] - ax, wy = ro[1] - ay, wz = ro[2] - az;
    const a = rd[0] * rd[0] + rd[1] * rd[1] + rd[2] * rd[2];
    const b = rd[0] * ux + rd[1] * uy + rd[2] * uz;
    const c = ux * ux + uy * uy + uz * uz;
    const d = rd[0] * wx + rd[1] * wy + rd[2] * wz;
    const e = ux * wx + uy * wy + uz * wz;
    const denom = a * c - b * b;
    let sN = 0, sD = denom, tN = 0, tD = denom;
    if (denom < 1e-6) {
      sN = 0; sD = 1; tN = e; tD = c;
    } else {
      sN = b * e - c * d;
      tN = a * e - b * d;
      if (sN < 0) { sN = 0; tN = e; tD = c; }
    }
    if (tN < 0) {
      tN = 0;
      if (-d < 0) sN = 0; else if (-d > a) sN = sD; else { sN = -d; sD = a; }
    } else if (tN > tD) {
      tN = tD;
      if (-d + b < 0) sN = 0; else if (-d + b > a) sN = sD; else { sN = -d + b; sD = a; }
    }
    const sc = Math.abs(sN) < 1e-6 ? 0 : sN / sD;
    const tc = Math.abs(tN) < 1e-6 ? 0 : tN / tD;
    if (sc < 0.1) return null;
    const dx = wx + sc * rd[0] - tc * ux;
    const dy = wy + sc * rd[1] - tc * uy;
    const dz = wz + sc * rd[2] - tc * uz;
    return { t: sc, dist: Math.hypot(dx, dy, dz) };
  };

  const BOAT_CY = Math.cos(BOAT_YAW);
  const BOAT_SY = Math.sin(BOAT_YAW);

  const pickSceneObject = (clientX, clientY, viewProj, invViewProj, hawkPose) => {
    if (cachedTreeVersion !== sim.treeVersion) rebuildTreeMeta();
    const { ro, rd, px, py, w, h } = unprojectRay(clientX, clientY, invViewProj);

    let bestSmall = null; // { type, index, t, hitPos? }
    const considerSmall = (cand) => {
      if (!cand) return;
      if (!bestSmall || cand.t < bestSmall.t) bestSmall = cand;
    };

    // 1. Hawk (if active)
    const hawkActive = Boolean(hawkPose || (sim.telemetry && sim.telemetry[6] > 0.5));
    if (hawkActive) {
      const hx = hawkPose ? hawkPose.x : sim.telemetry[7];
      const hy = hawkPose ? hawkPose.y : sim.telemetry[8];
      const hz = hawkPose ? hawkPose.z : sim.telemetry[9];
      const rt = raySphereHit(ro, rd, hx, hy, hz, 1.45);
      const sp = projectPoint(hx, hy, hz, viewProj, w, h);
      if (rt > 0) {
        considerSmall({ type: 'hawk', index: 0, t: rt });
      } else if (sp && Math.hypot(sp.sx - px, sp.sy - py) <= 32) {
        considerSmall({ type: 'hawk', index: 0, t: sp.cw });
      }
    }

    // 2. Bobber
    if (sim.fisher && sim.fisher.length >= 6) {
      const bx = sim.fisher[3], by = sim.fisher[4], bz = sim.fisher[5];
      const rt = raySphereHit(ro, rd, bx, by, bz, 0.45);
      const sp = projectPoint(bx, by, bz, viewProj, w, h);
      if (rt > 0) {
        considerSmall({ type: 'bobber', index: 0, t: rt });
      } else if (sp && Math.hypot(sp.sx - px, sp.sy - py) <= 22) {
        considerSmall({ type: 'bobber', index: 0, t: sp.cw });
      }
    }

    // 3. Bread crumbs & 4. Fish
    const fish = sim.fish;
    const fCount = sim.fishCount;
    for (let i = 0; i < fCount; i++) {
      const o = i * FISH_STRIDE;
      const x = fish[o], y = fish[o + 1], z = fish[o + 2], kind = fish[o + 7];
      const isBread = kind >= 2.5;
      const r = isBread ? 0.38 : 0.55;
      const maxPx = isBread ? 22 : 24;
      const rt = raySphereHit(ro, rd, x, y, z, r);
      const sp = projectPoint(x, y, z, viewProj, w, h);
      if (rt > 0) {
        considerSmall({ type: isBread ? 'bread' : 'fish', index: i, t: rt });
      } else if (sp && Math.hypot(sp.sx - px, sp.sy - py) <= maxPx) {
        considerSmall({ type: isBread ? 'bread' : 'fish', index: i, t: sp.cw });
      }
    }

    // 5. Birds (screen-space pick within 20px, keeping closest score d2 + t * 1.2)
    const birds = sim.birds;
    const bCount = sim.birdCount;
    let bestBird = null;
    let bestBirdScore = Infinity;
    const birdMaxR2 = 20 * 20;
    for (let i = 0; i < bCount; i++) {
      const b = i * BIRD_STRIDE;
      const x = birds[b], y = birds[b + 1], z = birds[b + 2];
      const sp = projectPoint(x, y, z, viewProj, w, h);
      if (!sp) continue;
      const d2 = (sp.sx - px) * (sp.sx - px) + (sp.sy - py) * (sp.sy - py);
      if (d2 > birdMaxR2) continue;
      const score = d2 + sp.cw * 1.2;
      if (score < bestBirdScore) {
        bestBirdScore = score;
        bestBird = { type: 'bird', index: i, t: sp.cw };
      }
    }
    considerSmall(bestBird);

    // 6. Boat & Old Man (fisher) in boat local space (inverse rotation matching BOAT_WGSL)
    let bestLarge = null;
    const considerLarge = (cand) => {
      if (!cand) return;
      if (!bestLarge || cand.t < bestLarge.t) bestLarge = cand;
    };
    const bdx = ro[0] - BOAT_POS[0];
    const bdy = ro[1] - BOAT_POS[1];
    const bdz = ro[2] - BOAT_POS[2];
    const lro = [bdx * BOAT_CY - bdz * BOAT_SY, bdy, bdx * BOAT_SY + bdz * BOAT_CY];
    const lrd = [rd[0] * BOAT_CY - rd[2] * BOAT_SY, rd[1], rd[0] * BOAT_SY + rd[2] * BOAT_CY];
    const hullT = rayBoxIntersect(lro, lrd, [-1.05, -0.25, -2.30], [1.05, 1.75, 2.35]);
    const rodT = rayBoxIntersect(lro, lrd, [-0.35, 0.75, 0.10], [0.35, 2.25, 4.45]);
    const boatT = hullT > 0 && rodT > 0 ? Math.min(hullT, rodT) : hullT > 0 ? hullT : rodT;
    if (boatT > 0) {
      considerLarge({ type: 'fisher', index: 0, t: boatT });
    }

    // 7. Trees (segment ray-cylinder hit with generous twig pad)
    const trees = sim.trees;
    const segCount = sim.treeSegCount;
    for (let s = 0; s < segCount; s++) {
      const o = s * TREE_SEG_STRIDE;
      const x0 = trees[o], y0 = trees[o + 1], z0 = trees[o + 2], r0 = trees[o + 3];
      const x1 = trees[o + 4], y1 = trees[o + 5], z1 = trees[o + 6], r1 = trees[o + 7];
      const res = raySegmentDist(ro, rd, x0, y0, z0, x1, y1, z1);
      if (!res) continue;
      const pad = Math.max(Math.max(r0, r1) * 1.8, 0.14);
      if (res.dist <= pad) {
        considerLarge({ type: 'tree', index: treeSegOwner[s] || 0, t: res.t });
      }
    }

    // 8. Island terrain raymarch + binary refinement
    let islandHit = null;
    for (let t = 0.5; t <= 180.0; t += 0.8) {
      const x = ro[0] + rd[0] * t;
      const y = ro[1] + rd[1] * t;
      const z = ro[2] + rd[2] * t;
      const ih = islandHeight(x, z);
      if (ih > 0.01 && y <= ih) {
        let lo = Math.max(0.1, t - 0.8);
        let hi = t;
        for (let k = 0; k < 6; k++) {
          const mid = (lo + hi) * 0.5;
          const mx = ro[0] + rd[0] * mid;
          const my = ro[1] + rd[1] * mid;
          const mz = ro[2] + rd[2] * mid;
          if (my <= islandHeight(mx, mz)) hi = mid;
          else lo = mid;
        }
        const hx = ro[0] + rd[0] * hi;
        const hz = ro[2] + rd[2] * hi;
        islandHit = { type: 'island', index: 0, t: hi, hitPos: [hx, islandHeight(hx, hz), hz] };
        break;
      }
    }

    // 9. Lake water plane (y = 0)
    let lakeHit = null;
    if (rd[1] < -0.001) {
      const wt = -ro[1] / rd[1];
      if (wt > 0.2 && wt < 320.0) {
        lakeHit = { type: 'lake', index: 0, t: wt, hitPos: [ro[0] + rd[0] * wt, 0.0, ro[2] + rd[2] * wt] };
      }
    }

    // Resolve with 1.8m margin favoring small discrete entities over tree/boat behind them
    let discrete = null;
    if (bestSmall && bestLarge) {
      discrete = bestSmall.t <= bestLarge.t + 1.8 ? bestSmall : bestLarge;
    } else {
      discrete = bestSmall || bestLarge;
    }

    if (discrete) {
      if (islandHit && islandHit.t + 0.6 < discrete.t) {
        return { type: 'island', index: 0, hitPos: islandHit.hitPos };
      }
      return { type: discrete.type, index: discrete.index };
    }
    if (islandHit) return { type: 'island', index: 0, hitPos: islandHit.hitPos };
    if (lakeHit) return { type: 'lake', index: 0, hitPos: lakeHit.hitPos };
    return null;
  };

  const getSelectionAnchor = (sel, hawkPose) => {
    if (!sel) return null;
    switch (sel.type) {
      case 'bird': {
        const i = sel.index;
        if (i < 0 || i >= sim.birdCount) return null;
        const b = i * BIRD_STRIDE;
        return { pos: [sim.birds[b], sim.birds[b + 1], sim.birds[b + 2]], label: `BIRD #${i}` };
      }
      case 'hawk': {
        const active = hawkPose || (sim.telemetry && sim.telemetry[6] > 0.5);
        if (!active) return null;
        const x = hawkPose ? hawkPose.x : sim.telemetry[7];
        const y = hawkPose ? hawkPose.y : sim.telemetry[8];
        const z = hawkPose ? hawkPose.z : sim.telemetry[9];
        return { pos: [x, y, z], label: 'HAWK' };
      }
      case 'fish': {
        const i = sel.index;
        if (i < 0 || i >= sim.fishCount) return null;
        const o = i * FISH_STRIDE;
        return { pos: [sim.fish[o], sim.fish[o + 1], sim.fish[o + 2]], label: `FISH #${i}` };
      }
      case 'bread': {
        const i = sel.index;
        if (i < 0 || i >= sim.fishCount || sim.fish[i * FISH_STRIDE + 7] < 2.5) return null;
        const o = i * FISH_STRIDE;
        return { pos: [sim.fish[o], sim.fish[o + 1], sim.fish[o + 2]], label: `BREAD #${i}` };
      }
      case 'fisher':
        return { pos: [BOAT_POS[0], BOAT_POS[1] + 1.05, BOAT_POS[2]], label: 'OLD MAN & BOAT' };
      case 'bobber':
        if (!sim.fisher || sim.fisher.length < 6) return null;
        return { pos: [sim.fisher[3], sim.fisher[4], sim.fisher[5]], label: 'BOBBER' };
      case 'tree': {
        if (cachedTreeVersion !== sim.treeVersion) rebuildTreeMeta();
        const m = treesMeta[sel.index];
        if (!m) return null;
        return { pos: m.center, label: `TREE #${sel.index}` };
      }
      case 'island':
        return sel.hitPos ? { pos: sel.hitPos, label: 'ISLAND' } : null;
      case 'lake':
        return sel.hitPos ? { pos: sel.hitPos, label: 'LAKE' } : null;
      default:
        return null;
    }
  };

  const pickBirdAtScreen = (clientX, clientY, viewProj, centerFallback = false) => {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const px = centerFallback ? w * 0.5 : clientX - rect.left;
    const py = centerFallback ? h * 0.5 : clientY - rect.top;
    const maxR = centerFallback ? Math.max(w, h) * 0.65 : 38;
    const maxR2 = maxR * maxR;
    const birds = sim.birds;
    const n = sim.birdCount;
    let bestIdx = -1;
    let bestScore = Infinity;
    for (let i = 0; i < n; i++) {
      const b = i * BIRD_STRIDE;
      const x = birds[b], y = birds[b + 1], z = birds[b + 2];
      const cw = viewProj[3] * x + viewProj[7] * y + viewProj[11] * z + viewProj[15];
      if (cw <= 0.25) continue;
      const cx = (viewProj[0] * x + viewProj[4] * y + viewProj[8] * z + viewProj[12]) / cw;
      const cy = (viewProj[1] * x + viewProj[5] * y + viewProj[9] * z + viewProj[13]) / cw;
      if (cx < -1.05 || cx > 1.05 || cy < -1.05 || cy > 1.05) continue;
      const sx = (cx * 0.5 + 0.5) * w;
      const sy = (-cy * 0.5 + 0.5) * h;
      const d2 = (sx - px) * (sx - px) + (sy - py) * (sy - py);
      if (d2 > maxR2) continue;
      const st = birds[b + 10];
      const flyingBias = centerFallback && st > 0.5 && st < 1.5 ? 25000 : 0;
      const score = d2 + cw * 1.4 + flyingBias;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  let lastViewProj = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
  let lastInvViewProj = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
  let lastHawkPose = null;

  const updateCameraHint = () => {
    if (hintPill) {
      const inspSuffix = state.debugOpen ? ' · Click any object to inspect' : '';
      if (state.camMode === 'hawk') {
        hintPill.textContent = `HAWK 3P: W nose down (dive) · S nose up · A/D steer · Shift accelerate · Drag look · Scroll zoom · 1/2/3 cam${inspSuffix}`;
      } else if (state.camMode === 'follow') {
        hintPill.textContent = `FOLLOW: Click any bird · Drag orbit · Scroll zoom · [ / ] next/prev · 1/2/3 cam · R reset${inspSuffix}`;
      } else {
        hintPill.textContent = `Drag look · WASD / QE fly · Shift boost · Scroll zoom · 1/2/3 cam · B burst · H hawk · U ultra gfx · M audio · G debug${inspSuffix}`;
      }
    }
    if (followBadge) {
      if (state.camMode === 'free') {
        followBadge.classList.add('hidden');
      } else {
        followBadge.classList.remove('hidden');
      }
    }
  };

  const resetHawkSpawn = () => {
    state.hx = -16.0;
    state.hy = 13.0;
    state.hz = 18.0;
    state.hYaw = -0.68;
    state.hPitch = -0.06;
    state.hBank = 0.0;
    state.hSpeed = 13.5;
    state.hDiveTuck = 0.0;
    state.hLookYawOff = 0.0;
    state.hLookPitchOff = 0.0;
    state.hBlendReset = true;
  };

  const setCamMode = (mode) => {
    const next = mode === 'hawk' ? 'hawk' : mode === 'follow' ? 'follow' : 'free';
    const prev = state.camMode;
    if (next === prev) return;
    if (prev === 'hawk') {
      const f = cam._forwardVec(state.hYaw, state.hPitch);
      sim.setHawkPose(false, state.hx, state.hy, state.hz, f[0] * state.hSpeed, f[1] * state.hSpeed, f[2] * state.hSpeed);
      applyParams();
    }
    state.camMode = next;
    if (next === 'hawk') {
      if (sim.telemetry && sim.telemetry[6] > 0.5) {
        state.hx = sim.telemetry[7];
        state.hy = Math.max(3.5, sim.telemetry[8]);
        state.hz = sim.telemetry[9];
        const vx = sim.telemetry[10], vy = sim.telemetry[11], vz = sim.telemetry[12];
        const sp = Math.hypot(vx, vy, vz);
        if (sp > 0.5) {
          state.hYaw = Math.atan2(-vx, -vz);
          state.hPitch = clamp(Math.asin(clamp(vy / sp, -0.9, 0.9)), -0.85, 0.85);
          state.hSpeed = clamp(sp, 8.5, 22.0);
        }
        state.hBank = 0;
        state.hLookYawOff = 0;
        state.hLookPitchOff = 0;
        state.hBlendReset = true;
      } else {
        resetHawkSpawn();
      }
      const f = cam._forwardVec(state.hYaw, state.hPitch);
      sim.setHawkPose(true, state.hx, state.hy, state.hz, f[0] * state.hSpeed, f[1] * state.hSpeed, f[2] * state.hSpeed);
    } else if (next === 'follow') {
      if (state.followBirdIdx < 0 || state.followBirdIdx >= sim.birdCount) {
        const picked = pickBirdAtScreen(0, 0, lastViewProj, true);
        state.followBirdIdx = picked >= 0 ? picked : 0;
      }
      state.followBlendReset = true;
    } else {
      // Hand smoothly back to free camera at current viewpoint
      cam.targetPos = [...cam.pos];
      cam.targetYaw = cam.yaw;
      cam.targetPitch = cam.pitch;
    }
    updateCameraHint();
    syncButtons();
  };

  const syncButtons = () => {
    if (btnMurmur) btnMurmur.classList.toggle('active', state.mode === MODE_MURMURATION);
    if (btnRoost) btnRoost.classList.toggle('active', state.mode === MODE_ROOST);
    if (btnHawk) btnHawk.classList.toggle('active', state.hawkOn || state.camMode === 'hawk');
    if (btnPause) btnPause.textContent = state.paused ? 'Play' : 'Pause';
    if (btnCamFree) btnCamFree.classList.toggle('active', state.camMode === 'free');
    if (btnCamHawk) btnCamHawk.classList.toggle('active', state.camMode === 'hawk');
    if (btnCamFollow) btnCamFollow.classList.toggle('active', state.camMode === 'follow');
    if (btnUltra) {
      btnUltra.classList.toggle('active', state.ultraGfx);
      btnUltra.setAttribute('aria-pressed', state.ultraGfx ? 'true' : 'false');
    }
    if (btnDebug) btnDebug.classList.toggle('active', state.debugOpen);
    syncAudioButton();
  };
  updateCameraHint();
  syncButtons();

  btnAudio?.addEventListener('click', () => {
    audio.unlock();
    audio.setMuted(!audio.isMuted());
    syncAudioButton();
  });
  btnUltra?.addEventListener('click', () => {
    audio.unlock();
    state.ultraGfx = renderer.setEnhancedGraphics(!state.ultraGfx);
    syncButtons();
  });
  btnDebug?.addEventListener('click', () => {
    setDebugOpen(!state.debugOpen);
  });

  btnMurmur?.addEventListener('click', () => { audio.unlock(); state.mode = MODE_MURMURATION; applyParams(); syncButtons(); });
  btnRoost?.addEventListener('click', () => { audio.unlock(); state.mode = MODE_ROOST; applyParams(); syncButtons(); });
  btnBurst?.addEventListener('click', () => { audio.unlock(); sim.triggerBurst(); });
  btnHawk?.addEventListener('click', () => {
    audio.unlock();
    state.hawkOn = !state.hawkOn;
    if (!state.hawkOn && state.camMode === 'hawk') setCamMode('free');
    applyParams();
    syncButtons();
  });
  btnPause?.addEventListener('click', () => { audio.unlock(); state.paused = !state.paused; syncButtons(); });
  btnCamFree?.addEventListener('click', () => { audio.unlock(); setCamMode('free'); });
  btnCamHawk?.addEventListener('click', () => { audio.unlock(); setCamMode('hawk'); });
  btnCamFollow?.addEventListener('click', () => { audio.unlock(); setCamMode('follow'); });
  btnToggleBar?.addEventListener('click', () => { hudBar?.classList.toggle('collapsed'); });

  document.querySelectorAll('[data-preset]').forEach((el) => {
    el.addEventListener('click', () => {
      audio.unlock();
      if (state.camMode !== 'free') setCamMode('free');
      const p = el.getAttribute('data-preset') || 'lakefront';
      cam.applyPreset(p);
    });
  });

  rngBirds?.addEventListener('input', () => {
    const v = Number(rngBirds.value) | 0;
    if (lblBirds) lblBirds.textContent = String(v);
  });
  rngBirds?.addEventListener('change', () => {
    const v = clamp(Number(rngBirds.value) | 0, 100, 10000);
    state.birdCount = v;
    if (lblBirds) lblBirds.textContent = String(v);
    sim.reset(v);
    applyParams();
  });
  rngCoh?.addEventListener('input', () => {
    state.coh = Number(rngCoh.value);
    applyParams();
  });
  rngSpeed?.addEventListener('input', () => {
    state.speed = Number(rngSpeed.value);
    applyParams();
  });

  // Pointer & touch camera controls
  const pointers = new Map();
  let lastPinchDist = 0;

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    audio.unlock();
    canvas.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: 0, button: e.button });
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
      if (state.camMode === 'hawk') {
        if (prev.button === 2) {
          state.hLookYawOff = clamp(state.hLookYawOff - dx * 0.0055, -2.4, 2.4);
          state.hLookPitchOff = clamp(state.hLookPitchOff - dy * 0.0045, -1.0, 1.0);
        } else {
          state.hYaw -= dx * 0.0042;
          state.hPitch = clamp(state.hPitch - dy * 0.0036, -0.95, 0.95);
          state.hBank = clamp(state.hBank + dx * 0.02, -1.05, 1.05);
        }
      } else if (state.camMode === 'follow') {
        state.followYawOff -= dx * 0.0055;
        state.followPitchOff = clamp(state.followPitchOff + dy * 0.0045, -0.85, 1.15);
      } else {
        cam.onDrag(dx, dy, prev.button);
      }
    } else if (pointers.size === 2) {
      const [a, b] = Array.from(pointers.values());
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (lastPinchDist > 0) {
        const delta = (lastPinchDist - d) * 3.0;
        if (state.camMode === 'hawk') state.hChaseDist = clamp(state.hChaseDist + delta * 0.015, 2.4, 13.0);
        else if (state.camMode === 'follow') state.followDist = clamp(state.followDist + delta * 0.012, 1.0, 14.0);
        else cam.onWheel(delta);
      }
      lastPinchDist = d;
    }
  });
  const endPointer = (e) => {
    const prev = pointers.get(e.pointerId);
    if (prev && prev.button === 0 && prev.moved < 6) {
      if (state.debugOpen && debugPanel) {
        const picked = pickSceneObject(e.clientX, e.clientY, lastViewProj, lastInvViewProj, lastHawkPose);
        if (picked) {
          state.inspectSel = picked;
          debugPanel.setSelection(picked);
          debugPanel.setViewMode('ecs');
          if (state.camMode === 'follow' && picked.type === 'bird') {
            state.followBirdIdx = picked.index;
            state.followBlendReset = true;
          }
        }
      } else if (state.camMode === 'follow') {
        const picked = pickBirdAtScreen(e.clientX, e.clientY, lastViewProj, false);
        if (picked >= 0) {
          state.followBirdIdx = picked;
          state.followBlendReset = true;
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
    if (state.camMode === 'hawk') {
      state.hChaseDist = clamp(state.hChaseDist + e.deltaY * 0.008, 2.4, 13.0);
    } else if (state.camMode === 'follow') {
      state.followDist = clamp(state.followDist + e.deltaY * 0.006, 1.0, 14.0);
    } else {
      cam.onWheel(e.deltaY);
    }
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    audio.unlock();
    cam.keys.add(e.code);
    if (e.code === 'Digit1') setCamMode('free');
    if (e.code === 'Digit2') setCamMode('hawk');
    if (e.code === 'Digit3') setCamMode('follow');
    if (e.code === 'BracketLeft' && sim.birdCount > 0) {
      if (state.camMode !== 'follow') setCamMode('follow');
      state.followBirdIdx = (state.followBirdIdx - 1 + sim.birdCount) % sim.birdCount;
      state.followBlendReset = true;
    }
    if (e.code === 'BracketRight' && sim.birdCount > 0) {
      if (state.camMode !== 'follow') setCamMode('follow');
      state.followBirdIdx = (state.followBirdIdx + 1) % sim.birdCount;
      state.followBlendReset = true;
    }
    if (e.code === 'KeyR') {
      if (state.camMode === 'hawk') resetHawkSpawn();
      else if (state.camMode === 'follow') { state.followYawOff = 0; state.followPitchOff = 0.16; state.followDist = 2.05; }
      else cam.applyPreset('lakefront');
    }
    if (e.code === 'KeyB') sim.triggerBurst();
    if (e.code === 'KeyH') {
      state.hawkOn = !state.hawkOn;
      if (!state.hawkOn && state.camMode === 'hawk') setCamMode('free');
      applyParams();
      syncButtons();
    }
    if (e.code === 'KeyP') { state.paused = !state.paused; syncButtons(); }
    if (e.code === 'KeyM') { audio.setMuted(!audio.isMuted()); syncAudioButton(); }
    if (e.code === 'KeyU') {
      state.ultraGfx = renderer.setEnhancedGraphics(!state.ultraGfx);
      syncButtons();
    }
    if (e.code === 'KeyG' || e.code === 'Backquote') { setDebugOpen(!state.debugOpen); }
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

    let hawkPose = null;
    const k = cam.keys;
    const aspect = (canvas.clientWidth || window.innerWidth) / Math.max(1, canvas.clientHeight || window.innerHeight);
    let viewProj;
    let invViewProj;
    let camRight = [1, 0, 0];
    const wind = sampleWind(now * 0.001);
    let flightWind = null;
    let flightFx = [0, 0, wind.wx, wind.wz];
    let flightVel = [0, 0, -1, 0];

    if (state.camMode === 'hawk') {
      // Flight-simulator controls: A/D bank & steer, W nose down (dive), S nose up (climb), Shift accelerate
      const turnIn = (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0) - (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0);
      const pitchIn = (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0) - (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0);
      const boosting = k.has('ShiftLeft') || k.has('ShiftRight') || k.has('Space');

      const targetBank = clamp(-turnIn * 0.96, -1.10, 1.10);
      state.hBank += (targetBank - state.hBank) * (1 - Math.exp(-6.8 * dt));
      state.hYaw += (-state.hBank * 1.55 + turnIn * 0.45) * dt;

      if (pitchIn !== 0) {
        const pitchRate = pitchIn < 0 ? 1.55 : 1.35;
        state.hPitch = clamp(state.hPitch + pitchIn * pitchRate * dt, -1.18, 0.95);
      } else {
        state.hPitch *= Math.exp(-0.65 * dt);
      }

      const hFwd = cam._forwardVec(state.hYaw, state.hPitch);
      // Gravity dive acceleration: stooping picks up speed, pulling up trades speed for altitude
      const thrustSpeed = boosting ? 25.0 : 13.5;
      const gravityAccel = -hFwd[1] * 18.0;
      state.hSpeed += (thrustSpeed - state.hSpeed) * (1 - Math.exp(-1.6 * dt)) + gravityAccel * dt;
      state.hSpeed = clamp(state.hSpeed, 8.5, 30.0);

      const hvx = hFwd[0] * state.hSpeed;
      const hvy = hFwd[1] * state.hSpeed;
      const hvz = hFwd[2] * state.hSpeed;

      state.hx += hvx * dt;
      state.hy += hvy * dt;
      state.hz += hvz * dt;

      // Soft terrain/water clearance & airspace keep-in
      const minFloor = Math.max(1.6, islandHeight(state.hx, state.hz) + 1.1);
      if (state.hy < minFloor) {
        state.hy = minFloor;
        if (state.hPitch < 0) state.hPitch *= 0.2;
      }
      if (state.hy > 48.0) {
        state.hy = 48.0;
        if (state.hPitch > 0) state.hPitch *= 0.2;
      }
      state.hx = clamp(state.hx, -115.0, 115.0);
      state.hz = clamp(state.hz, -105.0, 105.0);

      // Peregrine stoop: tuck wings tightly when diving nose-down
      const targetTuck = clamp((-hFwd[1] - 0.10) / 0.55, 0.0, 1.0);
      state.hDiveTuck += (targetTuck - state.hDiveTuck) * (1 - Math.exp(-7.2 * dt));
      const targetAmp = state.hDiveTuck > 0.15
        ? Math.max(0.06, 0.72 * (1.0 - state.hDiveTuck * 0.92))
        : boosting ? 1.12 : hFwd[1] > 0.15 ? 1.02 : 0.72;
      state.hWingAmp += (targetAmp - state.hWingAmp) * (1 - Math.exp(-5.8 * dt));
      const flapFreq = state.hDiveTuck > 0.35 ? 0.8 : boosting ? 12.2 : 7.8;
      state.hWingPhase = (state.hWingPhase + flapFreq * dt) % (Math.PI * 200);

      sim.setHawkPose(true, state.hx, state.hy, state.hz, hvx, hvy, hvz);
      hawkPose = {
        x: state.hx,
        y: state.hy,
        z: state.hz,
        fx: hFwd[0],
        fy: hFwd[1],
        fz: hFwd[2],
        bank: state.hBank,
        wingPhase: state.hWingPhase,
        wingAmp: state.hWingAmp,
        diveTuck: state.hDiveTuck,
      };

      // Smooth 3rd-person chase camera behind & slightly above hawk + subtle speed FOV & micro-buffet
      const rawSpeedFx = clamp(
        clamp((state.hSpeed - 18.5) / 11.5, 0, 1) * 0.65 + clamp((state.hDiveTuck - 0.2) / 0.8, 0, 1) * 0.45,
        0,
        1,
      );
      state.hSpeedFx += (rawSpeedFx - state.hSpeedFx) * (1 - Math.exp(-7.5 * dt));
      const targetFov = 48.0 + state.hSpeedFx * 6.5 + state.hDiveTuck * 2.5;
      state.hFov += (targetFov - state.hFov) * (1 - Math.exp(-6.5 * dt));

      const camYaw = state.hYaw + state.hLookYawOff;
      const camPitch = clamp(state.hPitch - 0.18 + state.hLookPitchOff, -1.1, 0.9);
      const cf = cam._forwardVec(camYaw, camPitch);
      const buffetT = now * 0.001;
      const buffetAmp = state.hSpeedFx > 0.25 ? state.hSpeedFx * state.hSpeedFx * 0.014 : 0.0;
      const buffetX = Math.sin(buffetT * 37.0) * buffetAmp;
      const buffetY = Math.cos(buffetT * 43.0) * buffetAmp;
      const wantCam = [
        state.hx - cf[0] * state.hChaseDist + buffetX,
        Math.max(1.0, state.hy - cf[1] * state.hChaseDist + 0.55 + buffetY),
        state.hz - cf[2] * state.hChaseDist,
      ];
      const wantLook = [
        state.hx + hFwd[0] * 3.8,
        state.hy + hFwd[1] * 2.5 + 0.15,
        state.hz + hFwd[2] * 3.8,
      ];
      const blend = state.hBlendReset ? 1.0 : 1 - Math.exp(-8.5 * dt);
      state.hBlendReset = false;
      for (let i = 0; i < 3; i++) {
        state.hCamPos[i] += (wantCam[i] - state.hCamPos[i]) * blend;
        state.hLookPos[i] += (wantLook[i] - state.hLookPos[i]) * blend;
        cam.pos[i] = state.hCamPos[i];
      }
      cam.yaw = camYaw;
      cam.pitch = camPitch;
      const view = mat4LookAt(state.hCamPos, state.hLookPos, [0, 1, 0]);
      const proj = mat4Perspective((state.hFov * Math.PI) / 180, Math.max(0.1, aspect), 0.2, 420.0);
      viewProj = mat4Mul(proj, view);
      invViewProj = mat4Invert(viewProj);
      const rl = Math.hypot(-hFwd[2], hFwd[0]) || 1;
      camRight = [-hFwd[2] / rl, 0, hFwd[0] / rl];

      const relX = hvx - wind.wx;
      const relY = hvy;
      const relZ = hvz - wind.wz;
      const ias = Math.hypot(relX, relY, relZ);
      const headwind = -(hFwd[0] * wind.dirX + hFwd[2] * wind.dirZ);
      const crosswind = camRight[0] * wind.dirX + camRight[2] * wind.dirZ;
      flightWind = { active: true, ias, headwind, crosswind, dive: state.hDiveTuck, bank: state.hBank, windSpeed: wind.speed };
      flightFx = [state.hSpeedFx, state.hDiveTuck, wind.wx, wind.wz];
      flightVel = [relX, relY, relZ, clamp(state.hSpeedFx * 0.42, 0, 0.42)];

      if (followBadge) {
        const tag = state.hDiveTuck > 0.35 ? ' · STOOP' : '';
        const wRel = headwind > 0.35 ? 'HEAD' : headwind < -0.35 ? 'TAIL' : 'XWIND';
        followBadge.textContent = `HAWK${tag} · ${state.hSpeed.toFixed(1)} m/s · IAS ${ias.toFixed(1)} · WIND ${wind.speed.toFixed(1)} ${wind.compass} (${wRel})`;
      }
    } else if (state.camMode === 'follow' && sim.birdCount > 0) {
      const idx = clamp(state.followBirdIdx | 0, 0, sim.birdCount - 1);
      state.followBirdIdx = idx;
      const b = idx * BIRD_STRIDE;
      const bx = sim.birds[b], by = sim.birds[b + 1], bz = sim.birds[b + 2];
      const bfx = sim.birds[b + 4], bfy = sim.birds[b + 5], bfz = sim.birds[b + 6];
      const bState = Math.round(sim.birds[b + 10]) | 0;
      if (state.followPrevIdx !== idx || state.followBlendReset) {
        state.followPrevIdx = idx;
        state.followPrevPos = [bx, by, bz];
        const initSpd = bState === 1 ? 0.0 : 10.2;
        state.followVel = [bfx * initSpd, bfy * initSpd, bfz * initSpd];
      } else {
        const instVx = (bx - state.followPrevPos[0]) / dt;
        const instVy = (by - state.followPrevPos[1]) / dt;
        const instVz = (bz - state.followPrevPos[2]) / dt;
        const va = 1 - Math.exp(-8.0 * dt);
        const tvx = bState === 1 ? 0 : clamp(instVx, -24, 24);
        const tvy = bState === 1 ? 0 : clamp(instVy, -24, 24);
        const tvz = bState === 1 ? 0 : clamp(instVz, -24, 24);
        state.followVel[0] += (tvx - state.followVel[0]) * va;
        state.followVel[1] += (tvy - state.followVel[1]) * va;
        state.followVel[2] += (tvz - state.followVel[2]) * va;
        state.followPrevPos = [bx, by, bz];
      }

      const birdYaw = Math.atan2(-bfx, -bfz) + state.followYawOff;
      const birdPitch = clamp(Math.asin(clamp(bfy, -0.92, 0.92)) + state.followPitchOff, -1.0, 1.15);
      const cf = cam._forwardVec(birdYaw, -birdPitch);
      const wantCam = [
        bx - cf[0] * state.followDist,
        Math.max(0.85, by - cf[1] * state.followDist + 0.32),
        bz - cf[2] * state.followDist,
      ];
      const wantLook = [bx, by + 0.04, bz];
      const camBlend = state.followBlendReset ? 1.0 : 1 - Math.exp(-13.0 * dt);
      const lookBlend = state.followBlendReset ? 1.0 : 1 - Math.exp(-22.0 * dt);
      state.followBlendReset = false;
      for (let i = 0; i < 3; i++) {
        state.followCamPos[i] += (wantCam[i] - state.followCamPos[i]) * camBlend;
        state.followLookPos[i] += (wantLook[i] - state.followLookPos[i]) * lookBlend;
        cam.pos[i] = state.followCamPos[i];
      }
      const lx = state.followLookPos[0] - state.followCamPos[0];
      const ly = state.followLookPos[1] - state.followCamPos[1];
      const lz = state.followLookPos[2] - state.followCamPos[2];
      const ll = Math.hypot(lx, ly, lz) || 1;
      cam.yaw = Math.atan2(-lx, -lz);
      cam.pitch = Math.asin(clamp(ly / ll, -0.95, 0.95));
      const view = mat4LookAt(state.followCamPos, state.followLookPos, [0, 1, 0]);
      const proj = mat4Perspective((46 * Math.PI) / 180, Math.max(0.1, aspect), 0.15, 420.0);
      viewProj = mat4Mul(proj, view);
      invViewProj = mat4Invert(viewProj);
      const rl = Math.hypot(-lz, lx) || 1;
      camRight = [-lz / rl, 0, lx / rl];

      const relX = state.followVel[0] - wind.wx;
      const relY = state.followVel[1];
      const relZ = state.followVel[2] - wind.wz;
      const ias = Math.hypot(relX, relY, relZ);
      const headwind = -(bfx * wind.dirX + bfz * wind.dirZ);
      const crosswind = camRight[0] * wind.dirX + camRight[2] * wind.dirZ;
      const birdBank = sim.birds[b + 7] || 0;
      const birdDive = clamp((-bfy - 0.15) / 0.65, 0, 1);
      flightWind = { active: true, ias, headwind, crosswind, dive: birdDive, bank: birdBank, windSpeed: wind.speed };
      flightFx = [0, 0, wind.wx, wind.wz];
      flightVel = [relX, relY, relZ, clamp((ias - 12.0) / 18.0, 0.0, 0.16)];

      if (followBadge) {
        const stLbl = BIRD_STATE_LABELS[bState] || 'FLYING';
        followBadge.textContent = `BIRD #${idx} · ${stLbl} · IAS ${ias.toFixed(1)} m/s · WIND ${wind.speed.toFixed(1)} ${wind.compass}`;
      }
    } else {
      cam.update(dt);
      const mats = cam.matrices(aspect);
      viewProj = mats.viewProj;
      invViewProj = mats.invViewProj;
      const cf = cam._forwardVec(cam.yaw, cam.pitch);
      const rl = Math.hypot(-cf[2], cf[0]) || 1;
      camRight = [-cf[2] / rl, 0, cf[0] / rl];
    }
    lastViewProj = viewProj;
    lastInvViewProj = invViewProj;
    lastHawkPose = hawkPose;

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

    const camFwd = cam._forwardVec(cam.yaw, cam.pitch);
    const allowWhoosh = state.camMode === 'follow' || state.camMode === 'hawk';
    sim.setListener(cam.pos[0], cam.pos[1], cam.pos[2]);
    audio.updateListener(cam.pos, camFwd, [0, 1, 0]);
    audio.updateAmbient(sim.telemetry, cam.pos, dt, state.paused, hawkPose, allowWhoosh);
    audio.updateFlightWind(flightWind, dt, state.paused);
    const cues = sim.drainAudioCues();
    if (cues.length > 0) {
      audio.playEcsCues(cues, cam.pos, camRight, state.paused, allowWhoosh);
    }

    renderer.render({
      viewProj,
      invViewProj,
      camPos: cam.pos,
      time: now * 0.001,
      birds: sim.birds,
      birdCount: sim.birdCount,
      trees: sim.trees,
      treeSegCount: sim.treeSegCount,
      telemetry: sim.telemetry,
      hawkPose,
      fish: sim.fish,
      fishCount: sim.fishCount,
      fisher: sim.fisher,
      followBirdIdx: state.camMode === 'follow' ? state.followBirdIdx : -1,
      flightFx,
      flightVel,
    });

    if (debugPanel && state.debugOpen) {
      if (cachedTreeVersion !== sim.treeVersion) rebuildTreeMeta();
      if (now - state.lastStatusPoll >= 240) {
        state.lastStatusPoll = now;
        cachedStatus = sim.scriptReadStatus();
        if (cachedStatus) debugPanel.updateScriptStatus(cachedStatus);
      }
      debugPanel.update({
        telemetry: sim.telemetry,
        birds: sim.birds,
        birdCount: sim.birdCount,
        camPos: cam.pos,
        ecsMs: ecsMsSmooth,
        recentCues: audio.getRecentCues(),
        status: cachedStatus,
        forcedBirdIdx: state.camMode === 'follow' ? state.followBirdIdx : -1,
        fisher: sim.fisher,
        fish: sim.fish,
        fishCount: sim.fishCount,
        hawkPose,
        treesMeta,
      });

      if (reticleEl && reticleLbl) {
        const anchor = getSelectionAnchor(state.inspectSel, hawkPose);
        if (anchor) {
          const rect = canvas.getBoundingClientRect();
          const proj = projectPoint(anchor.pos[0], anchor.pos[1], anchor.pos[2], viewProj, rect.width, rect.height);
          if (proj && proj.sx >= -32 && proj.sx <= rect.width + 32 && proj.sy >= -32 && proj.sy <= rect.height + 32) {
            reticleEl.style.transform = `translate3d(${proj.sx.toFixed(1)}px, ${proj.sy.toFixed(1)}px, 0)`;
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

    fpsFrames++;
    fpsClock += dt;
    if (fpsClock >= 0.45) {
      const fps = Math.round(fpsFrames / fpsClock);
      if (statFps) statFps.textContent = `${fps}`;
      if (statBirds) statBirds.textContent = `${sim.birdCount}`;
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
