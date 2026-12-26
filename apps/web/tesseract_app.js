// Tesseract 4D — Zero-import WASM client + Orbit Camera + 4D Picking/W-Drag + 6-Plane Controls

import {
  BODY4_STRIDE,
  SPRING4_STRIDE,
  SLICE_VERT_STRIDE,
  TELEMETRY_LEN,
  AUDIO_CUE_STRIDE,
  SHAPE_SHORT,
  PRESETS,
  ROTATION_PLANES,
  GRAVITY_PRESETS,
  ROLE_MONOLITH,
  VIEW_MODE_BOTH,
} from './tesseract_constants.js';
import { TesseractWebGPURenderer } from './tesseract_webgpu.js';
import { TesseractAudioEngine } from './tesseract_audio.js';
import { TesseractDebugPanel } from './tesseract_debug_panel.js';
import { createWasmEcsBridge } from './ecs_explorer.js';

const DEFAULT_SEED = 0x5445535334443031n;
const DEFAULT_CAM4D = Object.freeze({
  phiXW: 0.28,
  phiYW: -0.14,
  phiZW: 0.12,
  observerW: 0.0,
});

function wrapAngle(rad) {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// ── Lightweight column-major 4x4 matrix math ─────────────────────────────────

function mat4Perspective(fovRad, aspect, near, far) {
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
  inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] - m[12] * m[1] * m[10] + m[12] * m[2] * m[9];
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

// ── 4D Quaternion Helpers ────────────────────────────────────────────────────

function qSafeNorm4(q) {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (len < 1e-5) return [0, 0, 0, 1];
  return [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
}

function qMul4(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function qConj4(q) {
  return [-q[0], -q[1], -q[2], q[3]];
}

function rot4Dq(v, ql, qr) {
  return qMul4(qMul4(qSafeNorm4(ql), v), qConj4(qSafeNorm4(qr)));
}

function rot4DqInv(v, ql, qr) {
  return qMul4(qMul4(qConj4(qSafeNorm4(ql)), v), qSafeNorm4(qr));
}

function quatFromAxisAngleVec(u) {
  const ang = Math.hypot(u[0], u[1], u[2]);
  if (ang <= 1e-8 || !Number.isFinite(ang)) return [0, 0, 0, 1];
  const half = ang * 0.5;
  const s = Math.sin(half) / ang;
  return [u[0] * s, u[1] * s, u[2] * s, Math.cos(half)];
}

// Exact su(2)_L ⊕ su(2)_R double-quaternion rotor matching pkg/cells-physics/math4d.blood
function rotorFrom4DCamAngles(xw, yw, zw) {
  const ql = qSafeNorm4(quatFromAxisAngleVec([-xw, -yw, -zw]));
  const qr = qSafeNorm4(quatFromAxisAngleVec([xw, yw, zw]));
  return { ql, qr };
}

function world4ToObs4(p4, observerW, ql, qr) {
  const shift = [p4[0], p4[1] - 1.2, p4[2], p4[3] - observerW];
  const r = rot4DqInv(shift, ql, qr);
  return [r[0], r[1] + 1.2, r[2], r[3]];
}

function obs4ToWorld4(pObs, observerW, ql, qr) {
  const shift = [pObs[0], pObs[1] - 1.2, pObs[2], pObs[3]];
  const r = rot4Dq(shift, ql, qr);
  return [r[0], r[1] + 1.2, r[2], r[3] + observerW];
}

function obs4To3(pObs, camW) {
  const denom = Math.max(camW - pObs[3], 0.32);
  const s = camW / denom;
  return [pObs[0] * s, pObs[1] * s, pObs[2] * s];
}

function proj4To3(x, y, z, w, camW, observerW = 0, ql = [0, 0, 0, 1], qr = [0, 0, 0, 1]) {
  return obs4To3(world4ToObs4([x, y, z, w], observerW, ql, qr), camW);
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
    if (this.ptr !== 0 && typeof this.e.blood_free === 'function') {
      this.e.blood_free(this.ptr, this.bytes);
    }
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

  f32View(n) {
    const p = this.ensureBytes(n * 4);
    return new Float32Array(this.e.memory.buffer, p, n);
  }

  free() {
    if (this.ptr !== 0 && typeof this.e.blood_free === 'function') {
      this.e.blood_free(this.ptr, this.bytes);
      this.ptr = 0;
      this.bytes = 0;
    }
  }
}

class TesseractWasm {
  constructor(exports) {
    this.e = exports;
    this.handle = 0n;
    this.bodiesBuf = new WasmBuffer(exports);
    this.springsBuf = new WasmBuffer(exports);
    this.sliceBuf = new WasmBuffer(exports);
    this.telBuf = new WasmBuffer(exports);
    this.audioBuf = new WasmBuffer(exports);
    this.scriptBuf = new WasmBuffer(exports);
    this._utf8Enc = new TextEncoder();
    this._utf8Dec = new TextDecoder();

    this.bodies = new Float32Array(0);
    this.springs = new Float32Array(0);
    this.sliceVerts = new Float32Array(0);
    this.telemetry = new Float32Array(TELEMETRY_LEN);

    this.bodyCount = 0;
    this.springCount = 0;
    this.sliceVertCount = 0;
  }

  static async load(url = '/tesseract.wasm') {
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
    return new TesseractWasm(e);
  }

  init(seed = DEFAULT_SEED) {
    if (typeof this.e.tess_init !== 'function') {
      throw new Error('tesseract.wasm is missing tess_init export');
    }
    this.handle = BigInt(this.e.tess_init(BigInt(seed)));
    if (this.handle === 0n) throw new Error('tess_init returned null handle');
    this.pullFrame();
  }

  reset(seed = DEFAULT_SEED) {
    if (this.handle === 0n || typeof this.e.tess_reset !== 'function') return;
    this.e.tess_reset(this.handle, BigInt(seed));
    this.pullFrame();
  }

  step(dt) {
    if (this.handle === 0n || typeof this.e.tess_step !== 'function') return;
    this.e.tess_step(this.handle, dt);
  }

  setPreset(preset) {
    if (this.handle === 0n || typeof this.e.tess_set_preset !== 'function') return;
    this.e.tess_set_preset(this.handle, preset >>> 0);
  }

  setGravity(gx, gy, gz, gw) {
    if (this.handle === 0n || typeof this.e.tess_set_gravity !== 'function') return;
    this.e.tess_set_gravity(this.handle, gx, gy, gz, gw);
  }

  setWSlice(w) {
    if (this.handle === 0n || typeof this.e.tess_set_w_slice !== 'function') return;
    this.e.tess_set_w_slice(this.handle, w);
  }

  setCamW(cw) {
    if (this.handle === 0n || typeof this.e.tess_set_cam_w !== 'function') return;
    this.e.tess_set_cam_w(this.handle, cw);
  }

  setCam4D(observerW, lx, ly, lz, lw, rx, ry, rz, rw) {
    if (this.handle === 0n || typeof this.e.tess_set_cam_4d !== 'function') return;
    this.e.tess_set_cam_4d(this.handle, observerW, lx, ly, lz, lw, rx, ry, rz, rw);
  }

  setWBound(wb) {
    if (this.handle === 0n || typeof this.e.tess_set_w_bound !== 'function') return;
    this.e.tess_set_w_bound(this.handle, wb);
  }

  setSpeed(mul) {
    if (this.handle === 0n || typeof this.e.tess_set_speed !== 'function') return;
    this.e.tess_set_speed(this.handle, mul);
  }

  setPaused(paused) {
    if (this.handle === 0n || typeof this.e.tess_set_paused !== 'function') return;
    this.e.tess_set_paused(this.handle, paused ? 1 : 0);
  }

  setSpinDrive(xy, xz, yz, xw, yw, zw) {
    if (this.handle === 0n || typeof this.e.tess_set_spin_drive !== 'function') return;
    this.e.tess_set_spin_drive(this.handle, xy, xz, yz, xw, yw, zw);
  }

  impulse6Plane(entityIdx, xy, xz, yz, xw, yw, zw) {
    if (this.handle === 0n || typeof this.e.tess_impulse_6plane !== 'function') return;
    this.e.tess_impulse_6plane(this.handle, entityIdx >>> 0, xy, xz, yz, xw, yw, zw);
  }

  spawnPolytope(shapeKind) {
    if (this.handle === 0n || typeof this.e.tess_spawn_polytope !== 'function') return;
    this.e.tess_spawn_polytope(this.handle, shapeKind >>> 0);
  }

  linkSpring() {
    if (this.handle === 0n || typeof this.e.tess_link_spring !== 'function') return;
    this.e.tess_link_spring(this.handle);
  }

  explode() {
    if (this.handle === 0n || typeof this.e.tess_explode !== 'function') return;
    this.e.tess_explode(this.handle);
  }

  grabStart(entityIdx, lx, ly, lz, lw, tx, ty, tz, tw) {
    if (this.handle === 0n || typeof this.e.tess_grab_start !== 'function') return;
    this.e.tess_grab_start(this.handle, entityIdx >>> 0, lx, ly, lz, lw, tx, ty, tz, tw);
  }

  grabMove(tx, ty, tz, tw) {
    if (this.handle === 0n || typeof this.e.tess_grab_move !== 'function') return;
    this.e.tess_grab_move(this.handle, tx, ty, tz, tw);
  }

  grabEnd() {
    if (this.handle === 0n || typeof this.e.tess_grab_end !== 'function') return;
    this.e.tess_grab_end(this.handle);
  }

  setHighlight(entityIdx) {
    if (this.handle === 0n || typeof this.e.tess_set_highlight !== 'function') return;
    this.e.tess_set_highlight(this.handle, entityIdx >>> 0);
  }

  _pullPlane(countFn, readFn, buf, stride, currentArr) {
    if (typeof readFn !== 'function') return { arr: currentArr, count: 0 };
    const rawCount = typeof countFn === 'function' ? (countFn(this.handle) >>> 0) : 0;
    if (rawCount === 0 && typeof countFn === 'function') return { arr: currentArr, count: 0 };
    const capFloats = Math.max(rawCount * stride, rawCount, stride);
    const view = buf.f32View(capFloats);
    const written = readFn(this.handle, buf.ptr, capFloats) >>> 0;
    if (written === 0) return { arr: currentArr, count: 0 };
    const out = currentArr.length === written ? currentArr : new Float32Array(written);
    out.set(view.subarray(0, Math.min(written, capFloats)));
    return { arr: out, count: Math.floor(written / stride) };
  }

  pullFrame() {
    if (this.handle === 0n) return;
    const b = this._pullPlane(this.e.tess_body_count, this.e.tess_read_bodies, this.bodiesBuf, BODY4_STRIDE, this.bodies);
    this.bodies = b.arr;
    this.bodyCount = b.count;

    const sp = this._pullPlane(this.e.tess_spring_count, this.e.tess_read_springs, this.springsBuf, SPRING4_STRIDE, this.springs);
    this.springs = sp.arr;
    this.springCount = sp.count;

    const sl = this._pullPlane(this.e.tess_slice_vert_count, this.e.tess_read_slice_verts, this.sliceBuf, SLICE_VERT_STRIDE, this.sliceVerts);
    this.sliceVerts = sl.arr;
    this.sliceVertCount = sl.count;

    if (typeof this.e.tess_read_telemetry === 'function') {
      const tv = this.telBuf.f32View(TELEMETRY_LEN);
      const n = this.e.tess_read_telemetry(this.handle, this.telBuf.ptr, TELEMETRY_LEN) >>> 0;
      if (n > 0) this.telemetry.set(tv.subarray(0, Math.min(n, TELEMETRY_LEN)));
    }
  }

  readAudioCues() {
    if (this.handle === 0n || typeof this.e.tess_read_audio_cues !== 'function') return [];
    const rawCount = typeof this.e.tess_audio_cue_count === 'function'
      ? (this.e.tess_audio_cue_count(this.handle) >>> 0)
      : 0;
    if (rawCount === 0) return [];
    const capFloats = Math.max(rawCount * AUDIO_CUE_STRIDE, rawCount);
    const view = this.audioBuf.f32View(capFloats);
    const written = this.e.tess_read_audio_cues(this.handle, this.audioBuf.ptr, capFloats) >>> 0;
    if (written === 0) return [];
    return Array.from(view.subarray(0, Math.min(written, capFloats)));
  }

  _readUtf8(fn, extraArgs = []) {
    const need = fn(this.handle, ...extraArgs, 0, 0) >>> 0;
    if (need === 0) return '';
    this.scriptBuf.u8View(need);
    const read = fn(this.handle, ...extraArgs, this.scriptBuf.ptr, need) >>> 0;
    if (read === 0) return '';
    return this._utf8Dec.decode(new Uint8Array(this.e.memory.buffer, this.scriptBuf.ptr, Math.min(read, need)));
  }

  scriptSetEnabled(slotId, enabled) {
    if (this.handle === 0n || typeof this.e.tess_script_set_enabled !== 'function') return false;
    return (this.e.tess_script_set_enabled(this.handle, slotId >>> 0, enabled ? 1 : 0) >>> 0) === 1;
  }

  scriptUpsert(slotId, enabled, src) {
    if (this.handle === 0n || typeof this.e.tess_script_set_source !== 'function') return false;
    const bytes = this._utf8Enc.encode(String(src ?? ''));
    const view = this.scriptBuf.u8View(Math.max(bytes.length, 1));
    if (bytes.length > 0) view.set(bytes);
    return (this.e.tess_script_set_source(this.handle, slotId >>> 0, enabled ? 1 : 0, this.scriptBuf.ptr, bytes.length) >>> 0) === 1;
  }

  scriptReadSource(slotId) {
    if (this.handle === 0n || typeof this.e.tess_script_get_source !== 'function') return '';
    try {
      return this._readUtf8(this.e.tess_script_get_source, [slotId >>> 0]);
    } catch {
      return '';
    }
  }

  scriptReadStatus() {
    if (this.handle === 0n || typeof this.e.tess_script_read_status !== 'function') return null;
    try {
      const raw = this._readUtf8(this.e.tess_script_read_status, []);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  destroy() {
    if (this.handle !== 0n && typeof this.e.tess_destroy === 'function') {
      this.e.tess_destroy(this.handle);
      this.handle = 0n;
    }
    this.bodiesBuf.free();
    this.springsBuf.free();
    this.sliceBuf.free();
    this.telBuf.free();
    this.audioBuf.free();
    this.scriptBuf.free();
  }
}

// ── Orbit / Pan / Zoom Camera ────────────────────────────────────────────────

class OrbitCamera {
  constructor() {
    this.reset();
    this.pos = [0, 2.5, 6.2];
    this._recomputePos();
  }

  reset() {
    this.target = [0, 1.8, 0];
    this.wantTarget = [0, 1.8, 0];
    this.yaw = 0.52;
    this.wantYaw = 0.52;
    this.pitch = -0.24;
    this.wantPitch = -0.24;
    this.dist = 6.2;
    this.wantDist = 6.2;
  }

  _recomputePos() {
    const cp = Math.cos(this.pitch);
    const fx = -Math.sin(this.yaw) * cp;
    const fy = Math.sin(this.pitch);
    const fz = -Math.cos(this.yaw) * cp;
    this.pos[0] = this.target[0] - fx * this.dist;
    this.pos[1] = Math.max(0.25, this.target[1] - fy * this.dist);
    this.pos[2] = this.target[2] - fz * this.dist;
  }

  onDrag(dx, dy, button = 0) {
    if (button === 2 || button === 1) {
      const rightX = Math.cos(this.wantYaw);
      const rightZ = -Math.sin(this.wantYaw);
      const scale = this.wantDist * 0.0014;
      this.wantTarget[0] = clamp(this.wantTarget[0] - rightX * dx * scale, -10, 10);
      this.wantTarget[2] = clamp(this.wantTarget[2] - rightZ * dx * scale, -10, 10);
      this.wantTarget[1] = clamp(this.wantTarget[1] + dy * scale, 0.15, 7.0);
      return;
    }
    this.wantYaw -= dx * 0.0065;
    this.wantPitch = clamp(this.wantPitch - dy * 0.0055, -1.35, 0.25);
  }

  onWheel(deltaY) {
    this.wantDist = clamp(this.wantDist * Math.exp(deltaY * 0.0012), 1.8, 22.0);
  }

  update(dt) {
    const a = 1 - Math.exp(-10.5 * dt);
    this.yaw += (this.wantYaw - this.yaw) * a;
    this.pitch += (this.wantPitch - this.pitch) * a;
    this.dist += (this.wantDist - this.dist) * a;
    this.target[0] += (this.wantTarget[0] - this.target[0]) * a;
    this.target[1] += (this.wantTarget[1] - this.target[1]) * a;
    this.target[2] += (this.wantTarget[2] - this.target[2]) * a;
    this._recomputePos();
  }

  matrices(aspect) {
    const view = mat4LookAt(this.pos, this.target, [0, 1, 0]);
    const proj = mat4Perspective((44 * Math.PI) / 180, Math.max(0.1, aspect), 0.08, 160.0);
    const viewProj = mat4Mul(proj, view);
    const invViewProj = mat4Invert(viewProj);
    return { viewProj, invViewProj };
  }
}

// ── Ray Picking against Projected 4D Polytopes ───────────────────────────────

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
    const iw = Math.abs(ww) > 1e-6 ? 1 / ww : 1;
    return [x * iw, y * iw, zz * iw];
  };
  const p0 = mul(0.0);
  const p1 = mul(1.0);
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
  const dl = Math.hypot(dx, dy, dz) || 1;
  return { ro: p0, rd: [dx / dl, dy / dl, dz / dl] };
}

function raySphereHit(ro, rd, cx, cy, cz, r) {
  const ox = ro[0] - cx, oy = ro[1] - cy, oz = ro[2] - cz;
  const b = ox * rd[0] + oy * rd[1] + oz * rd[2];
  const c = ox * ox + oy * oy + oz * oz - r * r;
  const disc = b * b - c;
  if (disc < 0) return -1;
  const t = -b - Math.sqrt(disc);
  if (t > 0.05) return t;
  const t2 = -b + Math.sqrt(disc);
  return t2 > 0.05 ? t2 : -1;
}

function intersectRayPlane(ro, rd, planeOrigin, planeNormal) {
  const denom = rd[0] * planeNormal[0] + rd[1] * planeNormal[1] + rd[2] * planeNormal[2];
  if (Math.abs(denom) < 1e-5) return null;
  const t = (
    (planeOrigin[0] - ro[0]) * planeNormal[0] +
    (planeOrigin[1] - ro[1]) * planeNormal[1] +
    (planeOrigin[2] - ro[2]) * planeNormal[2]
  ) / denom;
  if (!Number.isFinite(t) || t < 0.05 || t > 50.0) return null;
  return [ro[0] + rd[0] * t, ro[1] + rd[1] * t, ro[2] + rd[2] * t];
}

function projectPoint(x, y, z, viewProj, w, h) {
  const cw = viewProj[3] * x + viewProj[7] * y + viewProj[11] * z + viewProj[15];
  if (cw <= 0.05) return null;
  const cx = (viewProj[0] * x + viewProj[4] * y + viewProj[8] * z + viewProj[12]) / cw;
  const cy = (viewProj[1] * x + viewProj[5] * y + viewProj[9] * z + viewProj[13]) / cw;
  return { sx: (cx * 0.5 + 0.5) * w, sy: (-cy * 0.5 + 0.5) * h };
}

function bodyEntityIdx(sim, idx) {
  if (!sim || !Number.isFinite(idx) || idx < 0 || idx >= sim.bodyCount) return -1;
  const o = (idx | 0) * BODY4_STRIDE;
  if (o + 23 >= sim.bodies.length) return -1;
  return Math.round(sim.bodies[o + 23]);
}

function pickBody4(canvas, sim, clientX, clientY, invViewProj, camW, observerW, camQL, camQR) {
  const { ro, rd } = unprojectRay(canvas, clientX, clientY, invViewProj);
  let bestIdx = -1;
  let bestEntityIdx = -1;
  let bestRole = 1;
  let bestT = Infinity;
  let bestHit3 = [0, 0, 0];
  let bestPos4 = [0, 0, 0, 0];
  let bestObs4 = [0, 0, 0, 0];
  let bestLocal4 = [0, 0, 0, 0];

  const avail = Math.min(sim.bodyCount, Math.floor(sim.bodies.length / BODY4_STRIDE));
  for (let i = 0; i < avail; i++) {
    const o = i * BODY4_STRIDE;
    const px = sim.bodies[o], py = sim.bodies[o + 1], pz = sim.bodies[o + 2], pw = sim.bodies[o + 3];
    const pObs = world4ToObs4([px, py, pz, pw], observerW, camQL, camQR);
    if (camW - pObs[3] <= 0.34) continue;
    const p3 = obs4To3(pObs, camW);
    const he = Math.max(sim.bodies[o + 12] || 0.4, sim.bodies[o + 13] || 0.4, sim.bodies[o + 14] || 0.4, sim.bodies[o + 15] || 0.4);
    const sc = Math.max(sim.bodies[o + 22] || 1.0, 0.1);
    const role = Math.round(sim.bodies[o + 17] ?? 1);
    const persp = camW / Math.max(camW - pObs[3], 0.32);
    const r = Math.max(0.25, he * sc * persp * 1.18);

    const t = raySphereHit(ro, rd, p3[0], p3[1], p3[2], r);
    if (t > 0 && t < bestT) {
      bestT = t;
      bestIdx = i;
      bestEntityIdx = Math.round(sim.bodies[o + 23] ?? i);
      bestRole = role;
      bestHit3 = [ro[0] + rd[0] * t, ro[1] + rd[1] * t, ro[2] + rd[2] * t];
      bestPos4 = [px, py, pz, pw];
      bestObs4 = pObs;
      const ql = [sim.bodies[o + 4], sim.bodies[o + 5], sim.bodies[o + 6], sim.bodies[o + 7]];
      const qr = [sim.bodies[o + 8], sim.bodies[o + 9], sim.bodies[o + 10], sim.bodies[o + 11]];
      const invP = Math.max(camW - pObs[3], 0.32) / camW;
      const dObs = [
        (bestHit3[0] - p3[0]) * invP * 0.5,
        (bestHit3[1] - p3[1]) * invP * 0.5,
        (bestHit3[2] - p3[2]) * invP * 0.5,
        0,
      ];
      const dWorld = rot4Dq(dObs, camQL, camQR);
      bestLocal4 = rot4DqInv(dWorld, ql, qr);
    }
  }
  return {
    idx: bestIdx,
    entityIdx: bestEntityIdx,
    role: bestRole,
    t: bestT,
    hit3: bestHit3,
    pos4: bestPos4,
    obs4: bestObs4,
    local4: bestLocal4,
    ro,
    rd,
  };
}

// ── Boot ─────────────────────────────────────────────────────────────────────

async function boot() {
  const canvas = document.getElementById('tess-canvas');
  const banner = document.getElementById('status-banner');
  const setBanner = (msg, isErr = false) => {
    if (!banner) return;
    banner.textContent = msg;
    banner.classList.toggle('error', isErr);
    banner.classList.toggle('hidden', !msg);
  };

  if (!canvas) return;
  if (!navigator.gpu) {
    setBanner('WebGPU is required for Tesseract 4D. Open in Chrome, Edge, Arc, or Safari 26+.', true);
    return;
  }

  setBanner('Loading pure-Blood 4D WASM & WebGPU hypercube renderer…');
  let sim = null;
  let renderer = null;
  try {
    const [wasmMod, gpu] = await Promise.all([
      TesseractWasm.load('/tesseract.wasm'),
      (async () => {
        const r = new TesseractWebGPURenderer(canvas);
        await r.init();
        return r;
      })(),
    ]);
    sim = wasmMod;
    renderer = gpu;
    sim.init(DEFAULT_SEED);
    setBanner('');
  } catch (err) {
    console.error(err);
    setBanner(`Startup failed: ${err && err.message ? err.message : String(err)}`, true);
    return;
  }

  const cam = new OrbitCamera();
  const audio = new TesseractAudioEngine({ muted: false, volume: 0.56 });

  const state = {
    preset: 0,
    viewMode: VIEW_MODE_BOTH,
    wSlice: sim.telemetry[7] || 0.0,
    camW: sim.telemetry[8] || 3.8,
    wBound: sim.telemetry[9] || 2.4,
    autoSweep: false,
    gravityId: 'earth',
    spin: [0, 0, 0, 0.55, 0.35, 0.0],
    speedMul: 1.0,
    paused: false,
    panelOpen: window.innerWidth > 780,
    debugOpen: false,
    selectedBodyIdx: -1,
    lastStatusPoll: 0,
    // 4D Space Camera state
    phiXW: DEFAULT_CAM4D.phiXW,
    phiYW: DEFAULT_CAM4D.phiYW,
    phiZW: DEFAULT_CAM4D.phiZW,
    observerW: DEFAULT_CAM4D.observerW,
    hyperDrift: true,
    showLattice: true,
    showHopf: true,
    showEchoes: true,
  };

  let curCamQL = [0, 0, 0, 1];
  let curCamQR = [0, 0, 0, 1];
  let driftPhase = 0;

  const updateActiveCam4D = () => {
    const dXW = state.hyperDrift ? Math.sin(driftPhase * 0.43) * 0.14 : 0;
    const dYW = state.hyperDrift ? Math.cos(driftPhase * 0.31) * 0.09 : 0;
    const dZW = state.hyperDrift ? Math.sin(driftPhase * 0.27 + 1.1) * 0.11 : 0;
    const r = rotorFrom4DCamAngles(
      state.phiXW + dXW,
      state.phiYW + dYW,
      state.phiZW + dZW,
    );
    curCamQL = r.ql;
    curCamQR = r.qr;
    sim.setCam4D(
      state.observerW,
      curCamQL[0], curCamQL[1], curCamQL[2], curCamQL[3],
      curCamQR[0], curCamQR[1], curCamQR[2], curCamQR[3],
    );
  };
  updateActiveCam4D();

  document.body.classList.toggle('panel-collapsed', !state.panelOpen);

  // Sync initial spin drive to match UI smoothly
  sim.setSpinDrive(...state.spin);

  // DOM refs
  const statFps = document.getElementById('stat-fps');
  const statPreset = document.getElementById('stat-preset');
  const statWObs = document.getElementById('stat-wobs');
  const statWSlice = document.getElementById('stat-wslice');
  const statBodies = document.getElementById('stat-bodies');
  const statSlices = document.getElementById('stat-slices');
  const statEntities = document.getElementById('stat-entities');
  const btnAudio = document.getElementById('btn-audio');

  const sliderObserverW = document.getElementById('slider-observerw');
  const valObserverW = document.getElementById('val-observerw');
  const sliderPhiXW = document.getElementById('slider-phixw');
  const valPhiXW = document.getElementById('val-phixw');
  const sliderPhiYW = document.getElementById('slider-phiyw');
  const valPhiYW = document.getElementById('val-phiyw');
  const sliderPhiZW = document.getElementById('slider-phizw');
  const valPhiZW = document.getElementById('val-phizw');
  const btnHyperDrift = document.getElementById('btn-hyper-drift');
  const btnShowLattice = document.getElementById('btn-show-lattice');
  const btnShowHopf = document.getElementById('btn-show-hopf');
  const btnShowEchoes = document.getElementById('btn-show-echoes');
  const btnReset4D = document.getElementById('btn-reset-4d');

  const presetBtns = Array.from(document.querySelectorAll('[data-preset]'));
  const viewBtns = Array.from(document.querySelectorAll('[data-view]'));
  const speedBtns = Array.from(document.querySelectorAll('[data-speed]'));
  const spawnBtns = Array.from(document.querySelectorAll('[data-spawn]'));

  const sliderWSlice = document.getElementById('slider-wslice');
  const valWSlice = document.getElementById('val-wslice');
  const btnAutoSweep = document.getElementById('btn-auto-sweep');
  const sliderCamW = document.getElementById('slider-camw');
  const valCamW = document.getElementById('val-camw');
  const sliderWBound = document.getElementById('slider-wbound');
  const valWBound = document.getElementById('val-wbound');
  const gravitySelect = document.getElementById('gravity-select');
  const cpSimTime = document.getElementById('cp-sim-time');

  const spinSliders = [];
  const spinVals = [];
  const spinContainer = document.getElementById('spin-container');
  if (spinContainer) {
    spinContainer.innerHTML = '';
    for (let i = 0; i < ROTATION_PLANES.length; i++) {
      const plane = ROTATION_PLANES[i];
      const row = document.createElement('div');
      row.className = 'plane-row';
      const top = document.createElement('div');
      top.className = 'plane-top';
      const lbl = document.createElement('span');
      lbl.className = i >= 3 ? 'plane-name is-4d' : 'plane-name';
      lbl.textContent = plane;
      const val = document.createElement('span');
      val.className = 'plane-val';
      val.textContent = state.spin[i].toFixed(2);
      top.appendChild(lbl);
      top.appendChild(val);

      const sl = document.createElement('input');
      sl.type = 'range';
      sl.className = i >= 3 ? 'cp-slider is-4d' : 'cp-slider';
      sl.min = '-4';
      sl.max = '4';
      sl.step = '0.05';
      sl.value = String(state.spin[i]);
      sl.addEventListener('input', () => {
        audio.unlock();
        const v = Number(sl.value) || 0;
        state.spin[i] = v;
        val.textContent = v.toFixed(2);
        sim.setSpinDrive(...state.spin);
      });

      row.appendChild(top);
      row.appendChild(sl);
      spinContainer.appendChild(row);
      spinSliders.push(sl);
      spinVals.push(val);
    }
  }

  const btnClifford = document.getElementById('btn-clifford');
  const btnStopSpin = document.getElementById('btn-stop-spin');
  const btnLinkSpring = document.getElementById('btn-link-spring');
  const btnExplode = document.getElementById('btn-explode');
  const btnResetSim = document.getElementById('btn-reset-sim');
  const btnClosePanel = document.getElementById('btn-close-panel');
  const btnResetCam = document.getElementById('btn-reset-cam');
  const btnPause = document.getElementById('btn-pause');
  const btnPanel = document.getElementById('btn-panel');
  const btnDebug = document.getElementById('btn-debug');

  const reticleEl = document.getElementById('inspect-reticle');
  const reticleLbl = reticleEl ? reticleEl.querySelector('.ret-lbl') : null;
  const grabOverlay = document.getElementById('grab-overlay');
  const grabLine = document.getElementById('grab-line');
  const grabAnchorDot = document.getElementById('grab-anchor-dot');
  const grabTargetDot = document.getElementById('grab-target-dot');
  const grabWLabel = document.getElementById('grab-w-label');

  const debugPanelEl = document.getElementById('debug-panel');
  const debugResizer = document.getElementById('debug-resizer');

  let cachedStatus = sim.scriptReadStatus();

  const ecsBridge = createWasmEcsBridge({
    getExports: () => (sim ? sim.e : null),
    getHandle: () => (sim ? sim.handle : 0n),
    prefix: 'tess_',
    onMutated: () => {
      try { sim.pullFrame(); } catch {}
    },
  });

  const selectBody = (idx) => {
    const valid = Number.isFinite(idx) && idx >= 0 && idx < sim.bodyCount ? (idx | 0) : -1;
    state.selectedBodyIdx = valid;
    sim.setHighlight(valid >= 0 ? bodyEntityIdx(sim, valid) : -1);
    debugPanel?.setSelectedBody(valid);
  };

  const debugPanel = debugPanelEl
    ? new TesseractDebugPanel({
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
        onSelectBody: (idx) => selectBody(idx),
        onClose: () => setDebugOpen(false),
        onResize: () => renderer.resize(),
      })
    : null;

  if (cachedStatus && debugPanel) {
    debugPanel.updateScriptStatus(cachedStatus);
  }

  const syncSpinUi = () => {
    for (let i = 0; i < 6; i++) {
      if (spinSliders[i]) spinSliders[i].value = String(state.spin[i]);
      if (spinVals[i]) spinVals[i].textContent = state.spin[i].toFixed(2);
    }
  };

  const syncAudioButton = () => {
    if (!btnAudio) return;
    const muted = audio.isMuted();
    btnAudio.classList.toggle('muted', muted);
    btnAudio.setAttribute('aria-pressed', muted ? 'false' : 'true');
  };

  const syncControls = () => {
    for (const b of presetBtns) {
      b.classList.toggle('active', Number(b.getAttribute('data-preset')) === state.preset);
    }
    for (const b of viewBtns) {
      b.classList.toggle('active', Number(b.getAttribute('data-view')) === state.viewMode);
    }
    for (const b of speedBtns) {
      b.classList.toggle('active', Math.abs(Number(b.getAttribute('data-speed')) - state.speedMul) < 0.01);
    }
    if (sliderObserverW) sliderObserverW.value = state.observerW.toFixed(2);
    if (valObserverW) valObserverW.textContent = state.observerW.toFixed(2);
    if (sliderPhiXW) sliderPhiXW.value = state.phiXW.toFixed(2);
    if (valPhiXW) valPhiXW.textContent = state.phiXW.toFixed(2);
    if (sliderPhiYW) sliderPhiYW.value = state.phiYW.toFixed(2);
    if (valPhiYW) valPhiYW.textContent = state.phiYW.toFixed(2);
    if (sliderPhiZW) sliderPhiZW.value = state.phiZW.toFixed(2);
    if (valPhiZW) valPhiZW.textContent = state.phiZW.toFixed(2);
    if (btnHyperDrift) {
      btnHyperDrift.classList.toggle('active', state.hyperDrift);
      btnHyperDrift.textContent = state.hyperDrift ? '4D Drift: ON' : '4D Drift: OFF';
    }
    if (btnShowLattice) {
      btnShowLattice.classList.toggle('active', state.showLattice);
      btnShowLattice.textContent = state.showLattice ? 'Lattice: ON' : 'Lattice: OFF';
    }
    if (btnShowHopf) {
      btnShowHopf.classList.toggle('active', state.showHopf);
      btnShowHopf.textContent = state.showHopf ? 'Hopf: ON' : 'Hopf: OFF';
    }
    if (btnShowEchoes) {
      btnShowEchoes.classList.toggle('active', state.showEchoes);
      btnShowEchoes.textContent = state.showEchoes ? 'Echoes: ON' : 'Echoes: OFF';
    }
    if (sliderWSlice) sliderWSlice.value = String(state.wSlice);
    if (valWSlice) valWSlice.textContent = state.wSlice.toFixed(2);
    if (sliderCamW) sliderCamW.value = String(state.camW);
    if (valCamW) valCamW.textContent = state.camW.toFixed(2);
    if (sliderWBound) sliderWBound.value = String(state.wBound);
    if (valWBound) valWBound.textContent = `±${state.wBound.toFixed(2)}`;
    if (btnAutoSweep) {
      btnAutoSweep.classList.toggle('active', state.autoSweep);
      btnAutoSweep.textContent = state.autoSweep ? 'Auto-Sweep: ON' : 'Auto-Sweep: OFF';
    }
    if (btnPause) btnPause.textContent = state.paused ? 'Play' : 'Pause';
    if (btnPanel) btnPanel.classList.toggle('active', state.panelOpen);
    if (btnDebug) btnDebug.classList.toggle('active', state.debugOpen);
    if (statPreset) statPreset.textContent = PRESETS[state.preset] || 'Hyper-Cathedral';
    if (statWObs) statWObs.textContent = state.observerW.toFixed(2);
    syncSpinUi();
    syncAudioButton();
  };

  const setPanelOpen = (open) => {
    state.panelOpen = Boolean(open);
    document.body.classList.toggle('panel-collapsed', !state.panelOpen);
    syncControls();
  };

  const setDebugOpen = (open) => {
    state.debugOpen = Boolean(open);
    document.body.classList.toggle('debug-open', state.debugOpen);
    if (debugPanel) {
      debugPanel.setOpen(state.debugOpen);
      if (state.debugOpen) {
        cachedStatus = sim.scriptReadStatus();
        if (cachedStatus) debugPanel.updateScriptStatus(cachedStatus);
      }
    }
    if (!state.debugOpen && reticleEl) reticleEl.classList.add('hidden');
    renderer.resize();
    syncControls();
  };

  // Resizer for bottom debug panel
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

  // Controls wiring
  const resetCam4D = () => {
    state.phiXW = DEFAULT_CAM4D.phiXW;
    state.phiYW = DEFAULT_CAM4D.phiYW;
    state.phiZW = DEFAULT_CAM4D.phiZW;
    state.observerW = DEFAULT_CAM4D.observerW;
    driftPhase = 0;
    updateActiveCam4D();
    syncControls();
  };

  sliderObserverW?.addEventListener('input', () => {
    state.observerW = clamp(Number(sliderObserverW.value) || 0, -2.6, 2.6);
    if (valObserverW) valObserverW.textContent = state.observerW.toFixed(2);
    if (statWObs) statWObs.textContent = state.observerW.toFixed(2);
    updateActiveCam4D();
  });

  sliderPhiXW?.addEventListener('input', () => {
    state.phiXW = wrapAngle(Number(sliderPhiXW.value) || 0);
    if (valPhiXW) valPhiXW.textContent = state.phiXW.toFixed(2);
    updateActiveCam4D();
  });

  sliderPhiYW?.addEventListener('input', () => {
    state.phiYW = wrapAngle(Number(sliderPhiYW.value) || 0);
    if (valPhiYW) valPhiYW.textContent = state.phiYW.toFixed(2);
    updateActiveCam4D();
  });

  sliderPhiZW?.addEventListener('input', () => {
    state.phiZW = wrapAngle(Number(sliderPhiZW.value) || 0);
    if (valPhiZW) valPhiZW.textContent = state.phiZW.toFixed(2);
    updateActiveCam4D();
  });

  btnHyperDrift?.addEventListener('click', () => {
    state.hyperDrift = !state.hyperDrift;
    updateActiveCam4D();
    syncControls();
  });

  btnShowLattice?.addEventListener('click', () => {
    state.showLattice = !state.showLattice;
    syncControls();
  });

  btnShowHopf?.addEventListener('click', () => {
    state.showHopf = !state.showHopf;
    syncControls();
  });

  btnShowEchoes?.addEventListener('click', () => {
    state.showEchoes = !state.showEchoes;
    if (!state.showEchoes) renderer.clearEchoes();
    syncControls();
  });

  btnReset4D?.addEventListener('click', resetCam4D);

  btnAudio?.addEventListener('click', () => {
    audio.unlock();
    audio.setMuted(!audio.isMuted());
    syncAudioButton();
  });

  for (const b of presetBtns) {
    b.addEventListener('click', () => {
      audio.unlock();
      const p = Number(b.getAttribute('data-preset')) | 0;
      state.preset = p;
      state.selectedBodyIdx = -1;
      debugPanel?.setSelectedBody(-1);
      renderer.clearEchoes();
      sim.setPreset(p);
      sim.pullFrame();
      state.wSlice = sim.telemetry[7] || 0;
      state.camW = sim.telemetry[8] || state.camW;
      state.wBound = sim.telemetry[9] || state.wBound;
      if (p === 2) {
        state.spin = [0.65, 0.0, 0.0, 0.0, 0.0, 0.65];
      } else if (p === 4) {
        state.autoSweep = true;
      }
      sim.setSpinDrive(...state.spin);
      updateActiveCam4D();
      syncControls();
    });
  }

  for (const b of viewBtns) {
    b.addEventListener('click', () => {
      state.viewMode = Number(b.getAttribute('data-view')) | 0;
      syncControls();
    });
  }

  sliderWSlice?.addEventListener('input', () => {
    audio.unlock();
    state.autoSweep = false;
    state.wSlice = Number(sliderWSlice.value) || 0;
    sim.setWSlice(state.wSlice);
    syncControls();
  });

  btnAutoSweep?.addEventListener('click', () => {
    audio.unlock();
    state.autoSweep = !state.autoSweep;
    syncControls();
  });

  sliderCamW?.addEventListener('input', () => {
    state.camW = Number(sliderCamW.value) || 3.8;
    sim.setCamW(state.camW);
    if (valCamW) valCamW.textContent = state.camW.toFixed(2);
  });

  sliderWBound?.addEventListener('input', () => {
    state.wBound = Number(sliderWBound.value) || 2.4;
    sim.setWBound(state.wBound);
    if (valWBound) valWBound.textContent = `±${state.wBound.toFixed(2)}`;
  });

  gravitySelect?.addEventListener('change', () => {
    audio.unlock();
    const gp = GRAVITY_PRESETS.find((x) => x.id === gravitySelect.value) || GRAVITY_PRESETS[0];
    state.gravityId = gp.id;
    sim.setGravity(gp.g[0], gp.g[1], gp.g[2], gp.g[3]);
  });

  btnClifford?.addEventListener('click', () => {
    audio.unlock();
    state.spin = [0.95, 0.0, 0.0, 0.0, 0.0, 0.95];
    sim.setSpinDrive(...state.spin);
    syncSpinUi();
  });

  btnStopSpin?.addEventListener('click', () => {
    state.spin = [0, 0, 0, 0, 0, 0];
    sim.setSpinDrive(0, 0, 0, 0, 0, 0);
    syncSpinUi();
  });

  for (const b of spawnBtns) {
    b.addEventListener('click', () => {
      audio.unlock();
      const kind = Number(b.getAttribute('data-spawn')) | 0;
      sim.spawnPolytope(kind);
    });
  }

  btnLinkSpring?.addEventListener('click', () => {
    audio.unlock();
    sim.linkSpring();
  });

  btnExplode?.addEventListener('click', () => {
    audio.unlock();
    sim.explode();
  });

  btnResetSim?.addEventListener('click', () => {
    audio.unlock();
    renderer.clearEchoes();
    sim.reset(DEFAULT_SEED);
    state.selectedBodyIdx = -1;
    debugPanel?.setSelectedBody(-1);
    sim.setPreset(state.preset);
    sim.setWSlice(state.wSlice);
    sim.setCamW(state.camW);
    sim.setWBound(state.wBound);
    sim.setSpinDrive(...state.spin);
    sim.setSpeed(state.speedMul);
    sim.setPaused(state.paused);
    const gp = GRAVITY_PRESETS.find((x) => x.id === state.gravityId) || GRAVITY_PRESETS[0];
    sim.setGravity(gp.g[0], gp.g[1], gp.g[2], gp.g[3]);
    updateActiveCam4D();
    syncControls();
  });

  btnResetCam?.addEventListener('click', () => {
    cam.reset();
    resetCam4D();
  });
  btnPause?.addEventListener('click', () => {
    audio.unlock();
    state.paused = !state.paused;
    sim.setPaused(state.paused);
    syncControls();
  });

  for (const b of speedBtns) {
    b.addEventListener('click', () => {
      audio.unlock();
      const sp = Number(b.getAttribute('data-speed'));
      if (Number.isFinite(sp) && sp > 0) {
        state.speedMul = sp;
        sim.setSpeed(sp);
        syncControls();
      }
    });
  }

  btnPanel?.addEventListener('click', () => setPanelOpen(!state.panelOpen));
  btnClosePanel?.addEventListener('click', () => setPanelOpen(false));
  btnDebug?.addEventListener('click', () => setDebugOpen(!state.debugOpen));

  syncControls();

  // Pointer & touch orbit + picking + Shift-click 6-plane impulse + 4D grab/W-scroll
  const pointers = new Map();
  let lastPinchDist = 0;
  let lastViewProj = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
  let lastInvViewProj = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
  let lastClientX = 0;
  let lastClientY = 0;

  const drag = {
    active: false,
    bodyIdx: -1,
    entityIdx: -1,
    local4: [0, 0, 0, 0],
    target4: [0, 0, 0, 0],
    targetObsW: 0.0,
    target3: [0, 0, 0],
    depth: 4.0,
    pointerId: -1,
  };

  const getCamFwd = () => {
    const fx = cam.target[0] - cam.pos[0];
    const fy = cam.target[1] - cam.pos[1];
    const fz = cam.target[2] - cam.pos[2];
    const fl = Math.hypot(fx, fy, fz) || 1;
    return [fx / fl, fy / fl, fz / fl];
  };

  const pushGrabTarget = () => {
    const cw = Math.max(1.2, state.camW);
    const invP = Math.max(cw - drag.targetObsW, 0.32) / cw;
    const pObs = [
      drag.target3[0] * invP,
      drag.target3[1] * invP,
      drag.target3[2] * invP,
      drag.targetObsW,
    ];
    const pw = obs4ToWorld4(pObs, state.observerW, curCamQL, curCamQR);
    drag.target4[0] = clamp(pw[0], -9.0, 9.0);
    drag.target4[1] = clamp(pw[1], 0.2, 8.5);
    drag.target4[2] = clamp(pw[2], -9.0, 9.0);
    drag.target4[3] = clamp(pw[3], -state.wBound, state.wBound);
    sim.grabMove(drag.target4[0], drag.target4[1], drag.target4[2], drag.target4[3]);
  };

  const updateDragFromClient = (clientX, clientY, altKey) => {
    const { ro, rd } = unprojectRay(canvas, clientX, clientY, lastInvViewProj);
    const camFwd = getCamFwd();
    const planeNormal = altKey ? [0, 1, 0] : camFwd;
    const planeOrigin = altKey
      ? drag.target3
      : [
          cam.pos[0] + camFwd[0] * drag.depth,
          cam.pos[1] + camFwd[1] * drag.depth,
          cam.pos[2] + camFwd[2] * drag.depth,
        ];
    const pt = intersectRayPlane(ro, rd, planeOrigin, planeNormal);
    if (!pt) return;
    drag.target3 = [pt[0], clamp(pt[1], 0.15, 9.0), pt[2]];
    pushGrabTarget();
  };

  const endGrab = () => {
    if (!drag.active) return;
    drag.active = false;
    drag.pointerId = -1;
    sim.grabEnd();
    document.body.classList.remove('grabbing-obj');
    grabOverlay?.classList.add('hidden');
  };

  const heldKeys = new Set();
  window.addEventListener('blur', () => {
    endGrab();
    heldKeys.clear();
  });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('pointerdown', (e) => {
    audio.unlock();
    lastClientX = e.clientX;
    lastClientY = e.clientY;
    canvas.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, moved: 0, button: e.button, shiftKey: e.shiftKey });

    if (pointers.size === 2) {
      endGrab();
      const [a, b] = Array.from(pointers.values());
      lastPinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      return;
    }

    if (e.button === 0 && !e.shiftKey && pointers.size === 1) {
      const hit = pickBody4(canvas, sim, e.clientX, e.clientY, lastInvViewProj, state.camW, state.observerW, curCamQL, curCamQR);
      if (hit.idx >= 0 && hit.entityIdx >= 0 && hit.role !== ROLE_MONOLITH) {
        const camFwd = getCamFwd();
        drag.active = true;
        drag.bodyIdx = hit.idx;
        drag.entityIdx = hit.entityIdx;
        drag.local4 = hit.local4;
        drag.target4 = [...hit.pos4];
        drag.targetObsW = hit.obs4[3];
        drag.target3 = [...hit.hit3];
        drag.depth = clamp(
          (hit.hit3[0] - cam.pos[0]) * camFwd[0] +
          (hit.hit3[1] - cam.pos[1]) * camFwd[1] +
          (hit.hit3[2] - cam.pos[2]) * camFwd[2],
          1.2,
          18.0,
        );
        drag.pointerId = e.pointerId;
        sim.grabStart(
          drag.entityIdx,
          drag.local4[0], drag.local4[1], drag.local4[2], drag.local4[3],
          drag.target4[0], drag.target4[1], drag.target4[2], drag.target4[3],
        );
        selectBody(hit.idx);
        document.body.classList.add('grabbing-obj');
      }
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    lastClientX = e.clientX;
    lastClientY = e.clientY;
    const prev = pointers.get(e.pointerId);
    if (drag.active && e.pointerId === drag.pointerId) {
      if (prev) {
        prev.moved += Math.hypot(e.clientX - prev.x, e.clientY - prev.y);
        prev.x = e.clientX;
        prev.y = e.clientY;
      }
      updateDragFromClient(e.clientX, e.clientY, e.altKey);
      return;
    }
    if (!prev) {
      if (pointers.size === 0) {
        const hit = pickBody4(canvas, sim, e.clientX, e.clientY, lastInvViewProj, state.camW, state.observerW, curCamQL, curCamQR);
        document.body.classList.toggle('hover-grabbable', hit.idx >= 0 && hit.role !== ROLE_MONOLITH);
      }
      return;
    }
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    prev.x = e.clientX;
    prev.y = e.clientY;
    prev.moved += Math.hypot(dx, dy);
    if (pointers.size === 1) {
      // Shift + Drag smoothly rotates the entire 4D universe (phiXW & phiYW)!
      if (e.shiftKey || prev.shiftKey) {
        state.phiXW = wrapAngle(state.phiXW + dx * 0.0068);
        state.phiYW = wrapAngle(state.phiYW - dy * 0.0068);
        if (sliderPhiXW) sliderPhiXW.value = state.phiXW.toFixed(2);
        if (valPhiXW) valPhiXW.textContent = state.phiXW.toFixed(2);
        if (sliderPhiYW) sliderPhiYW.value = state.phiYW.toFixed(2);
        if (valPhiYW) valPhiYW.textContent = state.phiYW.toFixed(2);
        updateActiveCam4D();
      } else {
        cam.onDrag(dx, dy, prev.button);
      }
    } else if (pointers.size === 2) {
      const [a, b] = Array.from(pointers.values());
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (lastPinchDist > 0) cam.onWheel((lastPinchDist - d) * 3.0);
      lastPinchDist = d;
    }
  });

  const endPointer = (e) => {
    const prev = pointers.get(e.pointerId);
    if (drag.active && e.pointerId === drag.pointerId) {
      endGrab();
    } else if (prev && prev.button === 0 && prev.moved < 6) {
      const hit = pickBody4(canvas, sim, e.clientX, e.clientY, lastInvViewProj, state.camW, state.observerW, curCamQL, curCamQR);
      if (prev.shiftKey && hit.idx >= 0 && hit.entityIdx >= 0 && hit.role !== ROLE_MONOLITH) {
        sim.impulse6Plane(hit.entityIdx, 2.2, 1.4, -1.2, 3.8, -2.5, 3.1);
        selectBody(hit.idx);
      } else {
        selectBody(hit.idx);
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
    if (drag.active) {
      // Scroll while dragging shifts grabbed object straight through the observer's 4th dimension W!
      drag.targetObsW = clamp(drag.targetObsW - e.deltaY * 0.0028, -state.wBound, state.wBound);
      pushGrabTarget();
    } else {
      cam.onWheel(e.deltaY);
    }
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
      return;
    }
    heldKeys.add(e.code);
    if (e.code === 'KeyP') {
      state.paused = !state.paused;
      sim.setPaused(state.paused);
      syncControls();
    } else if (e.code === 'KeyR') {
      cam.reset();
      resetCam4D();
    } else if (e.code === 'KeyM') {
      audio.unlock();
      audio.setMuted(!audio.isMuted());
      syncAudioButton();
    } else if (e.code === 'Backquote') {
      setDebugOpen(!state.debugOpen);
    }
  });

  window.addEventListener('keyup', (e) => {
    heldKeys.delete(e.code);
  });

  // Main render loop
  let lastNow = performance.now();
  let sweepPhase = 0;
  let fpsFrames = 0;
  let fpsClock = 0;
  let ecsMsSmooth = 0;
  let rafId = 0;

  const frame = (now) => {
    rafId = requestAnimationFrame(frame);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) * 0.001));
    lastNow = now;

    // Smooth continuous keyboard 4D camera rotations: Q/E (XW), T/G (YW), Z/C (ZW)
    const rotRate = 1.25 * dt;
    let cam4Changed = false;
    if (heldKeys.has('KeyQ')) { state.phiXW = wrapAngle(state.phiXW - rotRate); cam4Changed = true; }
    if (heldKeys.has('KeyE')) { state.phiXW = wrapAngle(state.phiXW + rotRate); cam4Changed = true; }
    if (heldKeys.has('KeyT')) { state.phiYW = wrapAngle(state.phiYW - rotRate); cam4Changed = true; }
    if (heldKeys.has('KeyG')) { state.phiYW = wrapAngle(state.phiYW + rotRate); cam4Changed = true; }
    if (heldKeys.has('KeyZ')) { state.phiZW = wrapAngle(state.phiZW - rotRate); cam4Changed = true; }
    if (heldKeys.has('KeyC')) { state.phiZW = wrapAngle(state.phiZW + rotRate); cam4Changed = true; }
    if (cam4Changed) {
      if (sliderPhiXW) sliderPhiXW.value = state.phiXW.toFixed(2);
      if (valPhiXW) valPhiXW.textContent = state.phiXW.toFixed(2);
      if (sliderPhiYW) sliderPhiYW.value = state.phiYW.toFixed(2);
      if (valPhiYW) valPhiYW.textContent = state.phiYW.toFixed(2);
      if (sliderPhiZW) sliderPhiZW.value = state.phiZW.toFixed(2);
      if (valPhiZW) valPhiZW.textContent = state.phiZW.toFixed(2);
    }

    if (state.hyperDrift && !state.paused) {
      driftPhase += dt * (0.55 + 0.45 * Math.min(state.speedMul, 2.0));
    }
    updateActiveCam4D();

    if (state.autoSweep && !state.paused) {
      sweepPhase += dt * 0.85 * state.speedMul;
      const lim = Math.max(0.8, Math.min(2.2, state.wBound * 0.82));
      state.wSlice = Math.sin(sweepPhase) * lim;
      sim.setWSlice(state.wSlice);
      if (sliderWSlice) sliderWSlice.value = state.wSlice.toFixed(2);
      if (valWSlice) valWSlice.textContent = state.wSlice.toFixed(2);
    }

    cam.update(dt);
    const aspect = (canvas.clientWidth || window.innerWidth) / Math.max(1, canvas.clientHeight || window.innerHeight);
    const { viewProj, invViewProj } = cam.matrices(aspect);
    lastViewProj = viewProj;
    lastInvViewProj = invViewProj;

    const t0 = performance.now();
    if (!state.paused) {
      sim.step(dt);
    }
    sim.pullFrame();
    const ecsMs = performance.now() - t0;
    ecsMsSmooth = ecsMsSmooth === 0 ? ecsMs : ecsMsSmooth * 0.9 + ecsMs * 0.1;

    const cues = sim.readAudioCues();
    if (cues.length > 0) audio.playCues(cues, state.paused);

    let selectedEntityId = -1;
    if (state.selectedBodyIdx >= 0 && state.selectedBodyIdx < sim.bodyCount) {
      selectedEntityId = bodyEntityIdx(sim, state.selectedBodyIdx);
    }

    renderer.render({
      viewProj,
      invViewProj,
      camPos: cam.pos,
      time: now * 0.001,
      camW: state.camW,
      wSlice: state.wSlice,
      wBound: state.wBound,
      viewMode: state.viewMode,
      bodies: sim.bodies,
      bodyCount: sim.bodyCount,
      springs: sim.springs,
      springCount: sim.springCount,
      sliceVerts: sim.sliceVerts,
      sliceVertCount: sim.sliceVertCount,
      selectedEntityId,
      camQL: curCamQL,
      camQR: curCamQR,
      observerW: state.observerW,
      showLattice: state.showLattice,
      showHopf: state.showHopf,
      showEchoes: state.showEchoes,
      paused: state.paused,
    });

    const tel = sim.telemetry;
    if (cpSimTime) cpSimTime.textContent = `${(tel[1] || 0).toFixed(1)}s`;

    // Live SVG projected spring tether + W = ... badge during 4D drag
    if (grabOverlay && grabLine && grabAnchorDot && grabTargetDot && drag.active) {
      let bo = -1;
      const avail = Math.min(sim.bodyCount, Math.floor(sim.bodies.length / BODY4_STRIDE));
      for (let i = 0; i < avail; i++) {
        if (Math.round(sim.bodies[i * BODY4_STRIDE + 23] ?? -1) === drag.entityIdx) {
          bo = i * BODY4_STRIDE;
          break;
        }
      }
      if (bo >= 0) {
        const px = sim.bodies[bo], py = sim.bodies[bo + 1], pz = sim.bodies[bo + 2], pw = sim.bodies[bo + 3];
        const ql = [sim.bodies[bo + 4], sim.bodies[bo + 5], sim.bodies[bo + 6], sim.bodies[bo + 7]];
        const qr = [sim.bodies[bo + 8], sim.bodies[bo + 9], sim.bodies[bo + 10], sim.bodies[bo + 11]];
        const r4 = rot4Dq(drag.local4, ql, qr);
        const a3 = proj4To3(px + r4[0], py + r4[1], pz + r4[2], pw + r4[3], state.camW, state.observerW, curCamQL, curCamQR);
        const t3 = proj4To3(drag.target4[0], drag.target4[1], drag.target4[2], drag.target4[3], state.camW, state.observerW, curCamQL, curCamQR);
        const rect = canvas.getBoundingClientRect();
        const pA = projectPoint(a3[0], a3[1], a3[2], viewProj, rect.width, rect.height);
        const pT = projectPoint(t3[0], t3[1], t3[2], viewProj, rect.width, rect.height);
        if (pA && pT) {
          grabLine.setAttribute('x1', pA.sx.toFixed(1));
          grabLine.setAttribute('y1', pA.sy.toFixed(1));
          grabLine.setAttribute('x2', pT.sx.toFixed(1));
          grabLine.setAttribute('y2', pT.sy.toFixed(1));
          grabAnchorDot.setAttribute('cx', pA.sx.toFixed(1));
          grabAnchorDot.setAttribute('cy', pA.sy.toFixed(1));
          grabTargetDot.setAttribute('cx', pT.sx.toFixed(1));
          grabTargetDot.setAttribute('cy', pT.sy.toFixed(1));
          if (grabWLabel) {
            grabWLabel.setAttribute('x', (pT.sx + 12).toFixed(1));
            grabWLabel.setAttribute('y', (pT.sy + 4).toFixed(1));
            grabWLabel.textContent = `W = ${drag.target4[3].toFixed(2)}`;
          }
          grabOverlay.classList.remove('hidden');
        } else {
          grabOverlay.classList.add('hidden');
        }
      } else {
        grabOverlay.classList.add('hidden');
      }
    } else if (grabOverlay) {
      grabOverlay.classList.add('hidden');
    }

    // Debug panel + inspect reticle
    if (debugPanel && state.debugOpen) {
      if (now - state.lastStatusPoll >= 280) {
        state.lastStatusPoll = now;
        cachedStatus = sim.scriptReadStatus();
        if (cachedStatus) debugPanel.updateScriptStatus(cachedStatus);
      }
      debugPanel.update({
        telemetry: sim.telemetry,
        bodies: sim.bodies,
        bodyCount: sim.bodyCount,
        springs: sim.springs,
        springCount: sim.springCount,
        sliceVertCount: sim.sliceVertCount,
        ecsMs: ecsMsSmooth,
        recentCues: audio.getRecentCues(),
      });

      if (reticleEl && reticleLbl && state.selectedBodyIdx >= 0 && state.selectedBodyIdx < sim.bodyCount) {
        const bo = state.selectedBodyIdx * BODY4_STRIDE;
        const p3 = proj4To3(sim.bodies[bo], sim.bodies[bo + 1], sim.bodies[bo + 2], sim.bodies[bo + 3], state.camW, state.observerW, curCamQL, curCamQR);
        const rect = canvas.getBoundingClientRect();
        const pt = projectPoint(p3[0], p3[1], p3[2], viewProj, rect.width, rect.height);
        if (pt && pt.sx >= -32 && pt.sx <= rect.width + 32 && pt.sy >= -32 && pt.sy <= rect.height + 32) {
          const sName = SHAPE_SHORT[Math.round(sim.bodies[bo + 16] || 0)] || 'POLY';
          const eid = Math.round(sim.bodies[bo + 23] ?? state.selectedBodyIdx);
          reticleEl.style.transform = `translate3d(${pt.sx.toFixed(1)}px, ${pt.sy.toFixed(1)}px, 0)`;
          reticleLbl.textContent = `${sName} #${eid} · W:${sim.bodies[bo + 3].toFixed(2)}`;
          reticleEl.classList.remove('hidden');
        } else {
          reticleEl.classList.add('hidden');
        }
      } else if (reticleEl) {
        reticleEl.classList.add('hidden');
      }
    } else if (reticleEl) {
      reticleEl.classList.add('hidden');
    }

    // Top-right telemetry strip
    fpsFrames += 1;
    fpsClock += dt;
    if (fpsClock >= 0.35) {
      const fps = Math.round(fpsFrames / fpsClock);
      if (statFps) statFps.textContent = String(fps);
      if (statWObs) statWObs.textContent = state.observerW.toFixed(2);
      if (statWSlice) statWSlice.textContent = (tel[7] || state.wSlice).toFixed(2);
      if (statBodies) statBodies.textContent = String(Math.round(tel[12] || sim.bodyCount));
      if (statSlices) statSlices.textContent = String(Math.round(tel[14] || Math.floor(sim.sliceVertCount / 3)));
      if (statEntities) statEntities.textContent = String(Math.round(tel[16] || sim.bodyCount));
      fpsFrames = 0;
      fpsClock = 0;
    }
  };

  rafId = requestAnimationFrame(frame);

  window.addEventListener('beforeunload', () => {
    cancelAnimationFrame(rafId);
    try { debugPanel?.dispose(); } catch {}
    try { ecsBridge?.dispose(); } catch {}
    try { audio.dispose(); } catch {}
    try { renderer.dispose(); } catch {}
    try { sim.destroy(); } catch {}
  });
}

boot();
