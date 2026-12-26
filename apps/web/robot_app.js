// Robot 3D — Zero-import WASM client + Orbit Camera + Picking + Joint Control UI

import {
  BODY_STRIDE,
  JOINT_STRIDE,
  SENSOR_STRIDE,
  MODULE_STRIDE,
  TELEMETRY_LEN,
  AUDIO_CUE_STRIDE,
  BODY_ROLES,
  LIMB_GROUPS,
  ROBOT_MODES,
  JOINT_DEFS,
} from './robot_constants.js';
import { RobotWebGPURenderer } from './robot_webgpu.js';
import { RobotAudioEngine } from './robot_audio.js';
import { RobotDebugPanel } from './robot_debug_panel.js';
import { createWasmEcsBridge } from './ecs_explorer.js';

const DEFAULT_SEED = 0x524F424F543031n;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const DEFAULT_KP = 120.0;
const DEFAULT_MAX_TORQUE = 85.0;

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

class RobotWasm {
  constructor(exports) {
    this.e = exports;
    this.handle = 0n;
    this.bodiesBuf = new WasmBuffer(exports);
    this.jointsBuf = new WasmBuffer(exports);
    this.sensorsBuf = new WasmBuffer(exports);
    this.modulesBuf = new WasmBuffer(exports);
    this.telBuf = new WasmBuffer(exports);
    this.audioBuf = new WasmBuffer(exports);
    this.scriptBuf = new WasmBuffer(exports);
    this._utf8Enc = new TextEncoder();
    this._utf8Dec = new TextDecoder();

    this.bodies = new Float32Array(0);
    this.joints = new Float32Array(0);
    this.sensors = new Float32Array(0);
    this.modules = new Float32Array(0);
    this.telemetry = new Float32Array(TELEMETRY_LEN);

    this.bodyCount = 0;
    this.jointCount = 0;
    this.sensorCount = 0;
    this.moduleCount = 0;
  }

  static async load(url = '/robot.wasm') {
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
    return new RobotWasm(e);
  }

  init(seed = DEFAULT_SEED) {
    if (typeof this.e.robot_init !== 'function') {
      throw new Error('robot.wasm is missing robot_init export');
    }
    this.handle = BigInt(this.e.robot_init(BigInt(seed)));
    if (this.handle === 0n) throw new Error('robot_init returned null handle');
    this.pullFrame();
  }

  reset(seed = DEFAULT_SEED) {
    if (this.handle === 0n || typeof this.e.robot_reset !== 'function') return;
    this.e.robot_reset(this.handle, BigInt(seed));
    this.pullFrame();
  }

  step(dt) {
    if (this.handle === 0n || typeof this.e.robot_step !== 'function') return;
    this.e.robot_step(this.handle, dt);
  }

  setMode(mode) {
    if (this.handle === 0n || typeof this.e.robot_set_mode !== 'function') return;
    this.e.robot_set_mode(this.handle, mode >>> 0);
  }

  setGravity(gy) {
    if (this.handle === 0n || typeof this.e.robot_set_gravity !== 'function') return;
    this.e.robot_set_gravity(this.handle, gy);
  }

  setGyro(on) {
    if (this.handle === 0n || typeof this.e.robot_set_gyro !== 'function') return;
    this.e.robot_set_gyro(this.handle, on ? 1 : 0);
  }

  setSpeed(mul) {
    if (this.handle === 0n || typeof this.e.robot_set_speed !== 'function') return;
    this.e.robot_set_speed(this.handle, mul);
  }

  setPaused(paused) {
    if (this.handle === 0n || typeof this.e.robot_set_paused !== 'function') return;
    this.e.robot_set_paused(this.handle, paused ? 1 : 0);
  }

  setJoint(idx, targetRad, enabled, kp = DEFAULT_KP, maxTorque = DEFAULT_MAX_TORQUE) {
    if (this.handle === 0n || typeof this.e.robot_set_joint !== 'function') return;
    this.e.robot_set_joint(this.handle, idx >>> 0, targetRad, enabled ? 1 : 0, kp, maxTorque);
  }

  setLimbEnabled(limbGroup, enabled) {
    if (this.handle === 0n || typeof this.e.robot_set_limb_enabled !== 'function') return;
    this.e.robot_set_limb_enabled(this.handle, limbGroup >>> 0, enabled ? 1 : 0);
  }

  push(ix, iy, iz) {
    if (this.handle === 0n || typeof this.e.robot_push !== 'function') return;
    this.e.robot_push(this.handle, ix, iy, iz);
  }

  poke(entityIdx, ix, iy, iz) {
    if (this.handle === 0n || typeof this.e.robot_poke !== 'function') return;
    this.e.robot_poke(this.handle, entityIdx >>> 0, ix, iy, iz);
  }

  dropCrate() {
    if (this.handle === 0n || typeof this.e.robot_drop_crate !== 'function') return;
    this.e.robot_drop_crate(this.handle);
  }

  dropBall() {
    if (this.handle === 0n || typeof this.e.robot_drop_ball !== 'function') return;
    this.e.robot_drop_ball(this.handle);
  }

  setHighlight(entityIdx) {
    if (this.handle === 0n || typeof this.e.robot_set_highlight !== 'function') return;
    this.e.robot_set_highlight(this.handle, entityIdx >>> 0);
  }

  grabStart(entityIdx, lx, ly, lz, tx, ty, tz) {
    if (this.handle === 0n || typeof this.e.robot_grab_start !== 'function') return;
    this.e.robot_grab_start(this.handle, entityIdx >>> 0, lx, ly, lz, tx, ty, tz);
  }

  grabMove(tx, ty, tz) {
    if (this.handle === 0n || typeof this.e.robot_grab_move !== 'function') return;
    this.e.robot_grab_move(this.handle, tx, ty, tz);
  }

  grabEnd() {
    if (this.handle === 0n || typeof this.e.robot_grab_end !== 'function') return;
    this.e.robot_grab_end(this.handle);
  }

  _pullPlane(countFn, readFn, buf, stride, currentArr) {
    if (typeof readFn !== 'function') return { arr: currentArr, count: 0 };
    const rawCount = typeof countFn === 'function' ? (countFn(this.handle) >>> 0) : 0;
    const capFloats = Math.max(rawCount * stride, rawCount, stride);
    if (rawCount === 0 && typeof countFn === 'function') {
      return { arr: currentArr, count: 0 };
    }
    const view = buf.f32View(capFloats);
    const written = readFn(this.handle, buf.ptr, capFloats) >>> 0;
    if (written === 0) return { arr: currentArr, count: 0 };
    const out = currentArr.length === written ? currentArr : new Float32Array(written);
    out.set(view.subarray(0, Math.min(written, capFloats)));
    return { arr: out, count: Math.floor(written / stride) };
  }

  pullFrame() {
    if (this.handle === 0n) return;
    const b = this._pullPlane(this.e.robot_body_count, this.e.robot_read_bodies, this.bodiesBuf, BODY_STRIDE, this.bodies);
    this.bodies = b.arr;
    this.bodyCount = b.count;

    const j = this._pullPlane(this.e.robot_joint_count, this.e.robot_read_joints, this.jointsBuf, JOINT_STRIDE, this.joints);
    this.joints = j.arr;
    this.jointCount = j.count;

    const s = this._pullPlane(this.e.robot_sensor_count, this.e.robot_read_sensors, this.sensorsBuf, SENSOR_STRIDE, this.sensors);
    this.sensors = s.arr;
    this.sensorCount = s.count;

    const m = this._pullPlane(this.e.robot_module_count, this.e.robot_read_modules, this.modulesBuf, MODULE_STRIDE, this.modules);
    this.modules = m.arr;
    this.moduleCount = m.count;

    if (typeof this.e.robot_read_telemetry === 'function') {
      const tv = this.telBuf.f32View(TELEMETRY_LEN);
      const n = this.e.robot_read_telemetry(this.handle, this.telBuf.ptr, TELEMETRY_LEN) >>> 0;
      if (n > 0) this.telemetry.set(tv.subarray(0, Math.min(n, TELEMETRY_LEN)));
    }
  }

  readAudioCues() {
    if (this.handle === 0n || typeof this.e.robot_read_audio_cues !== 'function') return [];
    const rawCount = typeof this.e.robot_audio_cue_count === 'function'
      ? (this.e.robot_audio_cue_count(this.handle) >>> 0)
      : 0;
    if (rawCount === 0) return [];
    const capFloats = Math.max(rawCount * AUDIO_CUE_STRIDE, rawCount);
    const view = this.audioBuf.f32View(capFloats);
    const written = this.e.robot_read_audio_cues(this.handle, this.audioBuf.ptr, capFloats) >>> 0;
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
    if (this.handle === 0n || typeof this.e.robot_script_set_enabled !== 'function') return false;
    return (this.e.robot_script_set_enabled(this.handle, slotId >>> 0, enabled ? 1 : 0) >>> 0) === 1;
  }

  scriptUpsert(slotId, enabled, src) {
    if (this.handle === 0n || typeof this.e.robot_script_set_source !== 'function') return false;
    const bytes = this._utf8Enc.encode(String(src ?? ''));
    const view = this.scriptBuf.u8View(Math.max(bytes.length, 1));
    if (bytes.length > 0) view.set(bytes);
    return (this.e.robot_script_set_source(this.handle, slotId >>> 0, enabled ? 1 : 0, this.scriptBuf.ptr, bytes.length) >>> 0) === 1;
  }

  scriptReadSource(slotId) {
    if (this.handle === 0n || typeof this.e.robot_script_get_source !== 'function') return '';
    try {
      return this._readUtf8(this.e.robot_script_get_source, [slotId >>> 0]);
    } catch {
      return '';
    }
  }

  scriptReadStatus() {
    if (this.handle === 0n || typeof this.e.robot_script_read_status !== 'function') return null;
    try {
      const raw = this._readUtf8(this.e.robot_script_read_status, []);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  destroy() {
    if (this.handle !== 0n && typeof this.e.robot_destroy === 'function') {
      this.e.robot_destroy(this.handle);
      this.handle = 0n;
    }
    this.bodiesBuf.free();
    this.jointsBuf.free();
    this.sensorsBuf.free();
    this.modulesBuf.free();
    this.telBuf.free();
    this.audioBuf.free();
    this.scriptBuf.free();
  }
}

// ── Orbit / Pan / Zoom Camera ────────────────────────────────────────────────

class OrbitCamera {
  constructor() {
    this.reset();
    this.pos = [0, 1.8, 4.2];
    this._recomputePos();
  }

  reset() {
    this.target = [0, 1.05, 0];
    this.wantTarget = [0, 1.05, 0];
    this.yaw = 0.48;
    this.wantYaw = 0.48;
    this.pitch = -0.22;
    this.wantPitch = -0.22;
    this.dist = 4.2;
    this.wantDist = 4.2;
  }

  _recomputePos() {
    const cp = Math.cos(this.pitch);
    const fx = -Math.sin(this.yaw) * cp;
    const fy = Math.sin(this.pitch);
    const fz = -Math.cos(this.yaw) * cp;
    this.pos[0] = this.target[0] - fx * this.dist;
    this.pos[1] = Math.max(0.18, this.target[1] - fy * this.dist);
    this.pos[2] = this.target[2] - fz * this.dist;
  }

  onDrag(dx, dy, button = 0, shiftKey = false) {
    if (button === 2 || button === 1 || shiftKey) {
      const rightX = Math.cos(this.wantYaw);
      const rightZ = -Math.sin(this.wantYaw);
      const scale = this.wantDist * 0.0014;
      this.wantTarget[0] = clamp(this.wantTarget[0] - rightX * dx * scale, -8, 8);
      this.wantTarget[2] = clamp(this.wantTarget[2] - rightZ * dx * scale, -8, 8);
      this.wantTarget[1] = clamp(this.wantTarget[1] + dy * scale, 0.15, 4.5);
      return;
    }
    this.wantYaw -= dx * 0.0065;
    this.wantPitch = clamp(this.wantPitch - dy * 0.0055, -1.35, 0.18);
  }

  onWheel(deltaY) {
    this.wantDist = clamp(this.wantDist * Math.exp(deltaY * 0.0012), 1.35, 16.0);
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
    const proj = mat4Perspective((42 * Math.PI) / 180, Math.max(0.1, aspect), 0.08, 120.0);
    const viewProj = mat4Mul(proj, view);
    const invViewProj = mat4Invert(viewProj);
    return { viewProj, invViewProj };
  }
}

// ── Ray Picking (Oriented Box / Sphere) ──────────────────────────────────────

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

function qRotate(qx, qy, qz, qw, vx, vy, vz) {
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

function qRotateConj(qx, qy, qz, qw, vx, vy, vz) {
  // Inverse quaternion rotation (conjugate for unit quat)
  const ux = -qx, uy = -qy, uz = -qz;
  const tx = 2 * (uy * vz - uz * vy);
  const ty = 2 * (uz * vx - ux * vz);
  const tz = 2 * (ux * vy - uy * vx);
  return [
    vx + qw * tx + (uy * tz - uz * ty),
    vy + qw * ty + (uz * tx - ux * tz),
    vz + qw * tz + (ux * ty - uy * tx),
  ];
}

function raySphereHit(ro, rd, r) {
  const b = ro[0] * rd[0] + ro[1] * rd[1] + ro[2] * rd[2];
  const c = ro[0] * ro[0] + ro[1] * ro[1] + ro[2] * ro[2] - r * r;
  const disc = b * b - c;
  if (disc < 0) return -1;
  const t = -b - Math.sqrt(disc);
  return t > 0.05 ? t : -1;
}

function rayAabbHit(ro, rd, hx, hy, hz) {
  const he = [hx, hy, hz];
  let tmin = -Infinity;
  let tmax = Infinity;
  for (let i = 0; i < 3; i++) {
    const inv = Math.abs(rd[i]) > 1e-6 ? 1 / rd[i] : 1e9;
    let t0 = (-he[i] - ro[i]) * inv;
    let t1 = (he[i] - ro[i]) * inv;
    if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
    if (t0 > tmin) tmin = t0;
    if (t1 < tmax) tmax = t1;
    if (tmax < tmin) return -1;
  }
  return tmin > 0.05 ? tmin : tmax > 0.05 ? tmax : -1;
}

function bodyEntityIdx(sim, idx) {
  if (!sim || !Number.isFinite(idx) || idx < 0 || idx >= sim.bodyCount) return -1;
  const o = (idx | 0) * BODY_STRIDE;
  if (o + 15 >= sim.bodies.length) return -1;
  return Math.round(sim.bodies[o + 15]);
}

function intersectRayPlane(ro, rd, planeOrigin, planeNormal) {
  const denom = rd[0] * planeNormal[0] + rd[1] * planeNormal[1] + rd[2] * planeNormal[2];
  if (Math.abs(denom) < 1e-5) return null;
  const t = (
    (planeOrigin[0] - ro[0]) * planeNormal[0] +
    (planeOrigin[1] - ro[1]) * planeNormal[1] +
    (planeOrigin[2] - ro[2]) * planeNormal[2]
  ) / denom;
  if (!Number.isFinite(t) || t < 0.05 || t > 40.0) return null;
  return [ro[0] + rd[0] * t, ro[1] + rd[1] * t, ro[2] + rd[2] * t];
}

function clampGrabTarget(pt) {
  const x = pt[0];
  const z = pt[2];
  const y = clamp(pt[1], 0.08, 8.0);
  const dist = Math.hypot(x, z);
  if (dist > 10.0) {
    const s = 10.0 / dist;
    return [x * s, y, z * s];
  }
  return [x, y, z];
}

function pickBody(canvas, sim, clientX, clientY, invViewProj) {
  const { ro, rd } = unprojectRay(canvas, clientX, clientY, invViewProj);
  let bestIdx = -1;
  let bestEntityIdx = -1;
  let bestT = Infinity;
  let bestLocal = [0, 0, 0];
  let bestHit = [0, 0, 0];
  let bestRole = -1;

  const avail = Math.min(sim.bodyCount, Math.floor(sim.bodies.length / BODY_STRIDE));
  for (let i = 0; i < avail; i++) {
    const o = i * BODY_STRIDE;
    const role = Math.round(sim.bodies[o + 11] || 0);
    if (role === 8) continue; // skip static platform floor when picking robot/props
    const px = sim.bodies[o], py = sim.bodies[o + 1], pz = sim.bodies[o + 2];
    const qx = sim.bodies[o + 3], qy = sim.bodies[o + 4], qz = sim.bodies[o + 5], qw = sim.bodies[o + 6];
    const ql = Math.hypot(qx, qy, qz, qw) || 1;
    const nqx = qx / ql, nqy = qy / ql, nqz = qz / ql, nqw = qw / ql;
    const lro = qRotateConj(nqx, nqy, nqz, nqw, ro[0] - px, ro[1] - py, ro[2] - pz);
    const lrd = qRotateConj(nqx, nqy, nqz, nqw, rd[0], rd[1], rd[2]);
    const hx = Math.max(0.03, sim.bodies[o + 7] || 0.1);
    const hy = Math.max(0.03, sim.bodies[o + 8] || 0.1);
    const hz = Math.max(0.03, sim.bodies[o + 9] || 0.1);
    const shapeKind = Math.round(sim.bodies[o + 10] || 0);

    const t = shapeKind === 1
      ? raySphereHit(lro, lrd, Math.max(hx, hy, hz) * 1.15)
      : rayAabbHit(lro, lrd, hx * 1.1, hy * 1.1, hz * 1.1);
    if (t > 0 && t < bestT) {
      bestT = t;
      bestIdx = i;
      bestEntityIdx = Math.round(sim.bodies[o + 15]);
      bestRole = role;
      bestHit = [ro[0] + rd[0] * t, ro[1] + rd[1] * t, ro[2] + rd[2] * t];
      bestLocal = qRotateConj(nqx, nqy, nqz, nqw, bestHit[0] - px, bestHit[1] - py, bestHit[2] - pz);
    }
  }
  return { idx: bestIdx, entityIdx: bestEntityIdx, t: bestT, hitWorld: bestHit, localAnchor: bestLocal, rd, ro, role: bestRole };
}

function projectPoint(x, y, z, viewProj, w, h) {
  const cw = viewProj[3] * x + viewProj[7] * y + viewProj[11] * z + viewProj[15];
  if (cw <= 0.05) return null;
  const cx = (viewProj[0] * x + viewProj[4] * y + viewProj[8] * z + viewProj[12]) / cw;
  const cy = (viewProj[1] * x + viewProj[5] * y + viewProj[9] * z + viewProj[13]) / cw;
  return { sx: (cx * 0.5 + 0.5) * w, sy: (-cy * 0.5 + 0.5) * h };
}

// ── Boot ─────────────────────────────────────────────────────────────────────

async function boot() {
  const canvas = document.getElementById('robot-canvas');
  const banner = document.getElementById('status-banner');
  const setBanner = (msg, isErr = false) => {
    if (!banner) return;
    banner.textContent = msg;
    banner.classList.toggle('error', isErr);
    banner.classList.toggle('hidden', !msg);
  };

  if (!canvas) return;
  if (!navigator.gpu) {
    setBanner('WebGPU is required for Robot 3D. Open in a WebGPU-capable browser (Chrome, Edge, Arc, Safari 26+).', true);
    return;
  }

  setBanner('Loading pure-Blood WASM & WebGPU robotics bay…');
  let sim = null;
  let renderer = null;
  try {
    const [wasmMod, gpu] = await Promise.all([
      RobotWasm.load('/robot.wasm'),
      (async () => {
        const r = new RobotWebGPURenderer(canvas);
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
  const audio = new RobotAudioEngine({ muted: false, volume: 0.62 });

  const state = {
    mode: 0,
    gravity: -9.81,
    gyroOn: true,
    speedMul: 1.0,
    paused: false,
    panelOpen: window.innerWidth > 780,
    debugOpen: false,
    selectedBodyIdx: -1,
    limbEnabled: [true, true, true, true, true],
    joints: JOINT_DEFS.map((d) => ({
      id: d.id,
      enabled: true,
      targetDeg: d.defaultDeg,
      dragging: false,
    })),
    lastStatusPoll: 0,
  };

  document.body.classList.toggle('panel-collapsed', !state.panelOpen);

  // DOM refs
  const statFps = document.getElementById('stat-fps');
  const statMode = document.getElementById('stat-mode');
  const statPower = document.getElementById('stat-power');
  const statBatt = document.getElementById('stat-batt');
  const statContacts = document.getElementById('stat-contacts');
  const statEntities = document.getElementById('stat-entities');
  const btnAudio = document.getElementById('btn-audio');

  const cpSimTime = document.getElementById('cp-sim-time');
  const cpGravityVal = document.getElementById('cp-gravity-val');
  const cpUprightBadge = document.getElementById('cp-upright-badge');
  const gravitySelect = document.getElementById('gravity-select');
  const btnGyro = document.getElementById('btn-gyro');
  const btnPush = document.getElementById('btn-push');
  const btnDropCrate = document.getElementById('btn-drop-crate');
  const btnDropBall = document.getElementById('btn-drop-ball');
  const btnResetSim = document.getElementById('btn-reset-sim');
  const btnClosePanel = document.getElementById('btn-close-panel');

  const sensPitch = document.getElementById('sens-pitch');
  const sensRoll = document.getElementById('sens-roll');
  const sensLidarF = document.getElementById('sens-lidar-f');
  const sensLidarLR = document.getElementById('sens-lidar-lr');
  const sensFootL = document.getElementById('sens-foot-l');
  const sensFootR = document.getElementById('sens-foot-r');
  const sensUpright = document.getElementById('sens-upright');
  const sensTorque = document.getElementById('sens-torque');

  const modeBtns = Array.from(document.querySelectorAll('[data-mode]'));
  const speedBtns = Array.from(document.querySelectorAll('[data-speed]'));
  const btnResetCam = document.getElementById('btn-reset-cam');
  const btnPause = document.getElementById('btn-pause');
  const btnPanel = document.getElementById('btn-panel');
  const btnDebug = document.getElementById('btn-debug');
  const reticleEl = document.getElementById('inspect-reticle');
  const reticleLbl = reticleEl ? reticleEl.querySelector('.ret-lbl') : null;
  const debugPanelEl = document.getElementById('debug-panel');
  const debugResizer = document.getElementById('debug-resizer');
  const jointsContainer = document.getElementById('joints-container');

  // Build 22 joint controls grouped into 5 collapsible limb groups from JOINT_DEFS
  const jointDom = [];
  const limbBtnDom = [];
  if (jointsContainer) {
    jointsContainer.innerHTML = '';
    for (let g = 0; g < LIMB_GROUPS.length; g++) {
      const grpDefs = JOINT_DEFS.filter((jd) => jd.limbGroup === g);
      const grpEl = document.createElement('div');
      grpEl.className = 'limb-group joint-group';

      const hdr = document.createElement('div');
      hdr.className = 'limb-hdr';
      hdr.setAttribute('role', 'button');
      hdr.setAttribute('tabindex', '0');
      hdr.setAttribute('aria-expanded', 'true');

      const hdrLeft = document.createElement('span');
      hdrLeft.className = 'limb-hdr-left';

      const chev = document.createElement('span');
      chev.className = 'limb-chev';
      chev.textContent = '▾';

      const title = document.createElement('span');
      title.className = 'limb-title';
      title.textContent = LIMB_GROUPS[g];

      const cnt = document.createElement('span');
      cnt.className = 'limb-count';
      cnt.textContent = `(${grpDefs.length})`;

      hdrLeft.appendChild(chev);
      hdrLeft.appendChild(title);
      hdrLeft.appendChild(cnt);

      const toggleGroup = () => {
        const collapsed = grpEl.classList.toggle('collapsed');
        chev.textContent = collapsed ? '▸' : '▾';
        hdr.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      };
      hdr.addEventListener('click', toggleGroup);
      hdr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleGroup();
        }
      });

      const pwrBtn = document.createElement('button');
      pwrBtn.type = 'button';
      pwrBtn.className = 'limb-pwr-btn';
      pwrBtn.textContent = 'PWR ON';
      pwrBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        audio.unlock();
        const nextEn = !state.limbEnabled[g];
        state.limbEnabled[g] = nextEn;
        sim.setLimbEnabled(g, nextEn);
        pwrBtn.textContent = nextEn ? 'PWR ON' : 'PWR OFF';
        pwrBtn.classList.toggle('is-off', !nextEn);
        for (const jd of grpDefs) {
          state.joints[jd.id].enabled = nextEn;
          if (jointDom[jd.id]) jointDom[jd.id].checkbox.checked = nextEn;
        }
      });
      limbBtnDom[g] = pwrBtn;
      hdr.appendChild(hdrLeft);
      hdr.appendChild(pwrBtn);
      grpEl.appendChild(hdr);

      const list = document.createElement('div');
      list.className = 'limb-joints joint-list';
      for (const jd of grpDefs) {
        const jState = state.joints[jd.id];

        const row = document.createElement('div');
        row.className = 'joint-row';

        const top = document.createElement('div');
        top.className = 'joint-top';

        const lbl = document.createElement('label');
        lbl.className = 'joint-name-wrap';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = true;
        cb.addEventListener('change', () => {
          audio.unlock();
          jState.enabled = cb.checked;
          sim.setJoint(jd.id, jState.targetDeg * DEG2RAD, jState.enabled, DEFAULT_KP, DEFAULT_MAX_TORQUE);
        });
        const nameSpan = document.createElement('span');
        nameSpan.textContent = jd.label;
        lbl.appendChild(cb);
        lbl.appendChild(nameSpan);

        const degEl = document.createElement('span');
        degEl.className = 'joint-deg';
        degEl.textContent = `${jd.defaultDeg.toFixed(0)}°`;

        top.appendChild(lbl);
        top.appendChild(degEl);

        const slider = document.createElement('input');
        slider.type = 'range';
        slider.className = 'joint-slider';
        slider.min = String(jd.minDeg);
        slider.max = String(jd.maxDeg);
        slider.step = '0.5';
        slider.value = String(jd.defaultDeg);

        const startDrag = () => { jState.dragging = true; };
        const endDrag = () => { jState.dragging = false; };
        slider.addEventListener('pointerdown', startDrag);
        slider.addEventListener('pointerup', endDrag);
        slider.addEventListener('pointercancel', endDrag);
        slider.addEventListener('blur', endDrag);
        slider.addEventListener('change', endDrag);
        slider.addEventListener('input', () => {
          audio.unlock();
          jState.dragging = true;
          const deg = Number(slider.value) || 0;
          jState.targetDeg = deg;
          degEl.textContent = `${deg.toFixed(1)}°`;
          if (state.mode !== 4) {
            state.mode = 4; // Switch to Manual so drag takes immediate effect
            sim.setMode(4);
            syncControls();
          }
          sim.setJoint(jd.id, deg * DEG2RAD, jState.enabled, DEFAULT_KP, DEFAULT_MAX_TORQUE);
        });

        const tqTrack = document.createElement('div');
        tqTrack.className = 'joint-torque-track';
        const tqFill = document.createElement('div');
        tqFill.className = 'joint-torque-fill';
        tqTrack.appendChild(tqFill);

        row.appendChild(top);
        row.appendChild(slider);
        row.appendChild(tqTrack);
        list.appendChild(row);

        jointDom[jd.id] = { checkbox: cb, slider, degEl, tqFill };
      }

      grpEl.appendChild(list);
      jointsContainer.appendChild(grpEl);
    }
  }

  let cachedStatus = sim.scriptReadStatus();

  const ecsBridge = createWasmEcsBridge({
    getExports: () => (sim ? sim.e : null),
    getHandle: () => (sim ? sim.handle : 0n),
    prefix: 'robot_',
    onMutated: () => {
      try {
        sim.pullFrame();
      } catch {}
    },
  });

  const selectBody = (idx) => {
    const valid = Number.isFinite(idx) && idx >= 0 && idx < sim.bodyCount ? (idx | 0) : -1;
    state.selectedBodyIdx = valid;
    sim.setHighlight(valid >= 0 ? bodyEntityIdx(sim, valid) : -1);
    debugPanel?.setSelectedBody(valid);
  };

  const debugPanel = debugPanelEl
    ? new RobotDebugPanel({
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

  const syncAudioButton = () => {
    if (!btnAudio) return;
    const muted = audio.isMuted();
    btnAudio.classList.toggle('muted', muted);
    btnAudio.setAttribute('aria-pressed', muted ? 'false' : 'true');
  };

  const syncControls = () => {
    for (const b of modeBtns) {
      b.classList.toggle('active', Number(b.getAttribute('data-mode')) === state.mode);
    }
    for (const b of speedBtns) {
      b.classList.toggle('active', Math.abs(Number(b.getAttribute('data-speed')) - state.speedMul) < 0.01);
    }
    if (btnGyro) {
      btnGyro.classList.toggle('active', state.gyroOn);
      btnGyro.textContent = state.gyroOn ? 'Gyro: ON' : 'Gyro: OFF';
    }
    if (btnPause) btnPause.textContent = state.paused ? 'Play' : 'Pause';
    if (btnPanel) btnPanel.classList.toggle('active', state.panelOpen);
    if (btnDebug) btnDebug.classList.toggle('active', state.debugOpen);
    if (cpGravityVal) cpGravityVal.textContent = `${state.gravity.toFixed(2)} m/s²`;
    if (statMode) statMode.textContent = ROBOT_MODES[state.mode] || 'Balance';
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

  // Resizable bottom debug stripe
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

  // Control event wiring
  btnAudio?.addEventListener('click', () => {
    audio.unlock();
    audio.setMuted(!audio.isMuted());
    syncAudioButton();
  });

  for (const btn of modeBtns) {
    btn.addEventListener('click', () => {
      audio.unlock();
      const m = Number(btn.getAttribute('data-mode')) | 0;
      state.mode = m;
      sim.setMode(m);
      syncControls();
    });
  }

  gravitySelect?.addEventListener('change', () => {
    audio.unlock();
    const gy = Number(gravitySelect.value);
    if (Number.isFinite(gy)) {
      state.gravity = gy;
      sim.setGravity(gy);
      syncControls();
    }
  });

  btnGyro?.addEventListener('click', () => {
    audio.unlock();
    state.gyroOn = !state.gyroOn;
    sim.setGyro(state.gyroOn);
    syncControls();
  });

  btnPush?.addEventListener('click', () => {
    audio.unlock();
    const angle = Math.atan2(cam.target[0] - cam.pos[0], cam.target[2] - cam.pos[2]);
    sim.push(Math.sin(angle) * 115.0, 6.0, Math.cos(angle) * 115.0);
  });

  btnDropCrate?.addEventListener('click', () => {
    audio.unlock();
    sim.dropCrate();
  });

  btnDropBall?.addEventListener('click', () => {
    audio.unlock();
    sim.dropBall();
  });

  btnResetSim?.addEventListener('click', () => {
    audio.unlock();
    sim.reset(DEFAULT_SEED);
    state.mode = 0;
    state.gyroOn = true;
    state.selectedBodyIdx = -1;
    state.limbEnabled = [true, true, true, true, true];
    for (let g = 0; g < limbBtnDom.length; g++) {
      limbBtnDom[g].textContent = 'PWR ON';
      limbBtnDom[g].classList.remove('is-off');
    }
    for (const jd of JOINT_DEFS) {
      state.joints[jd.id].enabled = true;
      state.joints[jd.id].targetDeg = jd.defaultDeg;
      state.joints[jd.id].dragging = false;
      if (jointDom[jd.id]) {
        jointDom[jd.id].checkbox.checked = true;
        jointDom[jd.id].slider.value = String(jd.defaultDeg);
        jointDom[jd.id].degEl.textContent = `${jd.defaultDeg.toFixed(0)}°`;
      }
    }
    debugPanel?.setSelectedBody(-1);
    sim.setGravity(state.gravity);
    sim.setSpeed(state.speedMul);
    sim.setPaused(state.paused);
    syncControls();
  });

  btnResetCam?.addEventListener('click', () => {
    cam.reset();
  });

  btnPause?.addEventListener('click', () => {
    audio.unlock();
    state.paused = !state.paused;
    sim.setPaused(state.paused);
    syncControls();
  });

  for (const btn of speedBtns) {
    btn.addEventListener('click', () => {
      audio.unlock();
      const sp = Number(btn.getAttribute('data-speed'));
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

  // Pointer & touch orbit + picking + Shift-click poke + direct object drag/drop
  const grabOverlay = document.getElementById('grab-overlay');
  const grabLine = document.getElementById('grab-line');
  const grabAnchorDot = document.getElementById('grab-anchor-dot');
  const grabTargetDot = document.getElementById('grab-target-dot');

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
    localAnchor: [0, 0, 0],
    target: [0, 0, 0],
    depth: 2.0,
    pointerId: -1,
  };

  const getCamFwd = () => {
    const fx = cam.target[0] - cam.pos[0];
    const fy = cam.target[1] - cam.pos[1];
    const fz = cam.target[2] - cam.pos[2];
    const fl = Math.hypot(fx, fy, fz) || 1;
    return [fx / fl, fy / fl, fz / fl];
  };

  const updateDragTargetFromClient = (clientX, clientY, altKey) => {
    const { ro, rd } = unprojectRay(canvas, clientX, clientY, lastInvViewProj);
    const camFwd = getCamFwd();
    const planeNormal = altKey ? [0, 1, 0] : camFwd;
    const planeOrigin = altKey
      ? drag.target
      : [
          cam.pos[0] + camFwd[0] * drag.depth,
          cam.pos[1] + camFwd[1] * drag.depth,
          cam.pos[2] + camFwd[2] * drag.depth,
        ];
    const pt = intersectRayPlane(ro, rd, planeOrigin, planeNormal);
    if (!pt) return;
    drag.target = clampGrabTarget(pt);
    sim.grabMove(drag.target[0], drag.target[1], drag.target[2]);
  };

  const endGrab = () => {
    if (!drag.active) return;
    drag.active = false;
    drag.pointerId = -1;
    sim.grabEnd();
    document.body.classList.remove('grabbing-obj');
    grabOverlay?.classList.add('hidden');
  };

  window.addEventListener('blur', endGrab);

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
      const hit = pickBody(canvas, sim, e.clientX, e.clientY, lastInvViewProj);
      if (hit.idx >= 0 && hit.entityIdx >= 0) {
        const camFwd = getCamFwd();
        drag.active = true;
        drag.bodyIdx = hit.idx;
        drag.entityIdx = hit.entityIdx;
        drag.localAnchor = hit.localAnchor;
        drag.target = clampGrabTarget(hit.hitWorld);
        drag.depth = clamp(
          (hit.hitWorld[0] - cam.pos[0]) * camFwd[0] +
          (hit.hitWorld[1] - cam.pos[1]) * camFwd[1] +
          (hit.hitWorld[2] - cam.pos[2]) * camFwd[2],
          0.8,
          12.0,
        );
        drag.pointerId = e.pointerId;
        sim.grabStart(
          drag.entityIdx,
          drag.localAnchor[0], drag.localAnchor[1], drag.localAnchor[2],
          drag.target[0], drag.target[1], drag.target[2],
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
      updateDragTargetFromClient(e.clientX, e.clientY, e.altKey);
      return;
    }
    if (!prev) {
      if (pointers.size === 0) {
        const hit = pickBody(canvas, sim, e.clientX, e.clientY, lastInvViewProj);
        document.body.classList.toggle('hover-grabbable', hit.idx >= 0);
      }
      return;
    }
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    prev.x = e.clientX;
    prev.y = e.clientY;
    prev.moved += Math.hypot(dx, dy);
    if (pointers.size === 1) {
      cam.onDrag(dx, dy, prev.button, prev.shiftKey);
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
      const hit = pickBody(canvas, sim, e.clientX, e.clientY, lastInvViewProj);
      if (prev.shiftKey && hit.idx >= 0 && hit.entityIdx >= 0) {
        const mag = 52.0;
        sim.poke(hit.entityIdx, hit.rd[0] * mag, hit.rd[1] * mag + 6.0, hit.rd[2] * mag);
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
      drag.depth = clamp(drag.depth - e.deltaY * 0.0025, 0.8, 12.0);
      updateDragTargetFromClient(lastClientX, lastClientY, e.altKey);
    } else {
      cam.onWheel(e.deltaY);
    }
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
      return;
    }
    if (e.code === 'KeyP') {
      state.paused = !state.paused;
      sim.setPaused(state.paused);
      syncControls();
    } else if (e.code === 'KeyR') {
      cam.reset();
    } else if (e.code === 'KeyM') {
      audio.unlock();
      audio.setMuted(!audio.isMuted());
      syncAudioButton();
    } else if (e.code === 'KeyG' || e.code === 'Backquote') {
      setDebugOpen(!state.debugOpen);
    }
  });

  // Main animation loop
  let lastNow = performance.now();
  let fpsFrames = 0;
  let fpsClock = 0;
  let ecsMsSmooth = 0;
  let rafId = 0;

  const frame = (now) => {
    rafId = requestAnimationFrame(frame);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) * 0.001));
    lastNow = now;

    cam.update(dt);
    const aspect = (canvas.clientWidth || window.innerWidth) / Math.max(1, canvas.clientHeight || window.innerHeight);
    const { viewProj, invViewProj } = cam.matrices(aspect);
    lastViewProj = viewProj;
    lastInvViewProj = invViewProj;

    // Step pure-Blood ECS physics simulation
    const t0 = performance.now();
    if (!state.paused) {
      sim.step(dt);
    }
    sim.pullFrame();
    const ecsMs = performance.now() - t0;
    ecsMsSmooth = ecsMsSmooth === 0 ? ecsMs : ecsMsSmooth * 0.9 + ecsMs * 0.1;

    // Audio updates
    audio.updateContinuous(sim.telemetry, sim.joints, sim.jointCount, dt, state.paused);
    const cues = sim.readAudioCues();
    if (cues.length > 0) {
      audio.playCues(cues, state.paused);
    }

    // Selected entity ID for renderer highlight uniform
    let selectedEntityId = -1;
    if (state.selectedBodyIdx >= 0 && state.selectedBodyIdx < sim.bodyCount) {
      const bo = state.selectedBodyIdx * BODY_STRIDE;
      selectedEntityId = Math.round(sim.bodies[bo + 15] || state.selectedBodyIdx);
    }

    renderer.render({
      viewProj,
      invViewProj,
      camPos: cam.pos,
      time: now * 0.001,
      bodies: sim.bodies,
      bodyCount: sim.bodyCount,
      joints: sim.joints,
      jointCount: sim.jointCount,
      sensors: sim.sensors,
      sensorCount: sim.sensorCount,
      selectedEntityId,
    });

    // Live sensor & joint slider sync (never fights user drag)
    const tel = sim.telemetry;
    if (cpSimTime) cpSimTime.textContent = `${(tel[1] || 0).toFixed(1)}s`;
    if (sensPitch) sensPitch.textContent = `${(tel[12] || 0).toFixed(1)}°`;
    if (sensRoll) sensRoll.textContent = `${(tel[13] || 0).toFixed(1)}°`;
    if (sensLidarF) sensLidarF.textContent = `${(tel[16] || 0).toFixed(2)} m`;
    if (sensLidarLR) sensLidarLR.textContent = `${(tel[17] || 0).toFixed(1)} / ${(tel[18] || 0).toFixed(1)} m`;
    if (sensFootL) sensFootL.textContent = `${(tel[14] || 0).toFixed(1)} N·s`;
    if (sensFootR) sensFootR.textContent = `${(tel[15] || 0).toFixed(1)} N·s`;
    const uprightVal = clamp(tel[5] || 0, 0, 1);
    const upPct = `${Math.round(uprightVal * 100)}%`;
    const isFallen = uprightVal < 0.72;
    if (sensUpright) sensUpright.textContent = upPct;
    if (cpUprightBadge) {
      cpUprightBadge.textContent = isFallen ? 'FALLEN' : upPct;
      cpUprightBadge.classList.toggle('is-fallen', isFallen);
    }
    if (sensTorque) sensTorque.textContent = `${Math.round(clamp(tel[19] || 0, 0, 1) * 100)}%`;

    // Projected spring tether while dragging an object
    if (grabOverlay && grabLine && grabAnchorDot && grabTargetDot && drag.active) {
      let bo = -1;
      const avail = Math.min(sim.bodyCount, Math.floor(sim.bodies.length / BODY_STRIDE));
      for (let i = 0; i < avail; i++) {
        if (Math.round(sim.bodies[i * BODY_STRIDE + 15]) === drag.entityIdx) {
          bo = i * BODY_STRIDE;
          break;
        }
      }
      if (bo >= 0) {
        const px = sim.bodies[bo], py = sim.bodies[bo + 1], pz = sim.bodies[bo + 2];
        const qx = sim.bodies[bo + 3], qy = sim.bodies[bo + 4], qz = sim.bodies[bo + 5], qw = sim.bodies[bo + 6];
        const ql = Math.hypot(qx, qy, qz, qw) || 1;
        const r = qRotate(qx / ql, qy / ql, qz / ql, qw / ql, drag.localAnchor[0], drag.localAnchor[1], drag.localAnchor[2]);
        const rect = canvas.getBoundingClientRect();
        const pA = projectPoint(px + r[0], py + r[1], pz + r[2], viewProj, rect.width, rect.height);
        const pT = projectPoint(drag.target[0], drag.target[1], drag.target[2], viewProj, rect.width, rect.height);
        if (pA && pT) {
          grabLine.setAttribute('x1', pA.sx.toFixed(1));
          grabLine.setAttribute('y1', pA.sy.toFixed(1));
          grabLine.setAttribute('x2', pT.sx.toFixed(1));
          grabLine.setAttribute('y2', pT.sy.toFixed(1));
          grabAnchorDot.setAttribute('cx', pA.sx.toFixed(1));
          grabAnchorDot.setAttribute('cy', pA.sy.toFixed(1));
          grabTargetDot.setAttribute('cx', pT.sx.toFixed(1));
          grabTargetDot.setAttribute('cy', pT.sy.toFixed(1));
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

    const jAvail = Math.min(sim.jointCount, Math.floor(sim.joints.length / JOINT_STRIDE), JOINT_DEFS.length);
    for (let i = 0; i < jAvail; i++) {
      const dom = jointDom[i];
      const jState = state.joints[i];
      if (!dom || !jState) continue;
      const jo = i * JOINT_STRIDE;
      const angleDeg = (sim.joints[jo + 6] || 0) * RAD2DEG;
      const tqNorm = clamp(sim.joints[jo + 8] || 0, 0, 1);
      dom.tqFill.style.width = `${(tqNorm * 100).toFixed(1)}%`;
      if (!jState.dragging) {
        const jd = JOINT_DEFS[i];
        const clampedDeg = clamp(angleDeg, jd.minDeg, jd.maxDeg);
        dom.slider.value = clampedDeg.toFixed(1);
        dom.degEl.textContent = `${angleDeg.toFixed(1)}°`;
      }
    }

    // Debug panel & projected inspect reticle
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
        joints: sim.joints,
        jointCount: sim.jointCount,
        sensors: sim.sensors,
        sensorCount: sim.sensorCount,
        modules: sim.modules,
        moduleCount: sim.moduleCount,
        ecsMs: ecsMsSmooth,
        recentCues: audio.getRecentCues(),
      });

      if (reticleEl && reticleLbl && state.selectedBodyIdx >= 0 && state.selectedBodyIdx < sim.bodyCount) {
        const bo = state.selectedBodyIdx * BODY_STRIDE;
        const rect = canvas.getBoundingClientRect();
        const pt = projectPoint(sim.bodies[bo], sim.bodies[bo + 1], sim.bodies[bo + 2], viewProj, rect.width, rect.height);
        if (pt && pt.sx >= -32 && pt.sx <= rect.width + 32 && pt.sy >= -32 && pt.sy <= rect.height + 32) {
          const roleName = BODY_ROLES[Math.round(sim.bodies[bo + 11] || 0)] || 'BODY';
          const eid = Math.round(sim.bodies[bo + 15] || state.selectedBodyIdx);
          reticleEl.style.transform = `translate3d(${pt.sx.toFixed(1)}px, ${pt.sy.toFixed(1)}px, 0)`;
          reticleLbl.textContent = `${roleName} #${eid}`;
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

    // Top-right stats strip
    fpsFrames += 1;
    fpsClock += dt;
    if (fpsClock >= 0.4) {
      const fps = Math.round(fpsFrames / fpsClock);
      if (statFps) statFps.textContent = String(fps);
      if (statPower) statPower.textContent = `${(tel[6] || 0).toFixed(0)} W`;
      if (statBatt) statBatt.textContent = `${Math.round(tel[7] || 0)}%`;
      if (statContacts) statContacts.textContent = String(Math.round(tel[8] || 0));
      if (statEntities) statEntities.textContent = String(Math.round(tel[21] || sim.bodyCount));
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
