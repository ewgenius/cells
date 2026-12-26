// Matrix Time Playground — Zero-import WASM client + 3rd-person Neo controller + Branching Timeline UI

import {
  BODY_STRIDE,
  PLAYER_STRIDE,
  GHOST_PLAYER_STRIDE,
  GHOST_BODY_STRIDE,
  TRAIL_STRIDE,
  TELEMETRY_LEN,
  AUDIO_CUE_STRIDE,
  PLAYER_ACTION_LEN,
  AGENT_STRIDE,
  MAX_AGENTS,
  ACRO_WALL_FLIP,
  ACRO_RAGDOLL,
  ACRO_GETUP,
  ACRO_CLIMB,
  LIMB_ALL,
  ALERT_DEAD,
  ROLE_LADDER,
  ROLE_WALL,
  BODY_ROLES,
  BRANCH_COLORS,
  AUDIO_CUE_TIME_SLOW,
  AUDIO_CUE_FORK_SPLIT,
} from './matrix_constants.js';
import { MatrixWebGPURenderer } from './matrix_webgpu.js';
import { MatrixAudioEngine } from './matrix_audio.js';
import { MatrixDebugPanel } from './matrix_debug_panel.js';
import { createWasmEcsBridge } from './ecs_explorer.js';
import { parseGlbRig, createRigAnimator } from './glb_skin.js';

const DEFAULT_SEED = 0x4D41545249583031n; // "MATRIX01"
const DASH_COOLDOWN_SEC = 0.35;
const MAX_GHOST_NEOS = 4;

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

class MatrixWasm {
  constructor(exports) {
    this.e = exports;
    this.handle = 0n;
    this.bodiesBuf = new WasmBuffer(exports);
    this.playerBuf = new WasmBuffer(exports);
    this.ghostPlayersBuf = new WasmBuffer(exports);
    this.ghostBodiesBuf = new WasmBuffer(exports);
    this.trailsBuf = new WasmBuffer(exports);
    this.telBuf = new WasmBuffer(exports);
    this.audioBuf = new WasmBuffer(exports);
    this.playerActionBuf = new WasmBuffer(exports);
    this.agentsBuf = new WasmBuffer(exports);
    this.utf8Buf = new WasmBuffer(exports);
    this._utf8Enc = new TextEncoder();
    this._utf8Dec = new TextDecoder();

    this.bodies = new Float32Array(0);
    this.player = new Float32Array(PLAYER_STRIDE);
    this.playerAction = new Float32Array(PLAYER_ACTION_LEN);
    this.agents = new Float32Array(0);
    this.ghostPlayers = new Float32Array(0);
    this.ghostBodies = new Float32Array(0);
    this.trails = new Float32Array(0);
    this.telemetry = new Float32Array(TELEMETRY_LEN);

    this.bodyCount = 0;
    this.agentCount = 0;
    this.ghostPlayerCount = 0;
    this.ghostBodyCount = 0;
    this.trailCount = 0;
  }

  static async load(url = '/matrix.wasm') {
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
    return new MatrixWasm(e);
  }

  init(seed = DEFAULT_SEED) {
    if (typeof this.e.mtx_init !== 'function') {
      throw new Error('matrix.wasm is missing mtx_init export');
    }
    this.handle = BigInt(this.e.mtx_init(BigInt(seed)));
    if (this.handle === 0n) throw new Error('mtx_init returned null handle');
    this.pullFrame();
  }

  reset(seed = DEFAULT_SEED) {
    if (this.handle === 0n || typeof this.e.mtx_reset !== 'function') return;
    this.e.mtx_reset(this.handle, BigInt(seed));
    this.pullFrame();
  }

  step(dt) {
    if (this.handle === 0n || typeof this.e.mtx_step !== 'function') return;
    this.e.mtx_step(this.handle, dt);
  }

  setInput(moveX, moveZ, camYaw, camPitch, sprint, jumpPressed) {
    if (this.handle === 0n || typeof this.e.mtx_set_input !== 'function') return;
    this.e.mtx_set_input(this.handle, moveX, moveZ, camYaw, camPitch, sprint ? 1 : 0, jumpPressed ? 1 : 0);
  }

  grabOrThrow(aimX, aimY, aimZ, charge) {
    if (this.handle === 0n || typeof this.e.mtx_grab_or_throw !== 'function') return 0;
    return this.e.mtx_grab_or_throw(this.handle, aimX, aimY, aimZ, charge) >>> 0;
  }

  setThrowCharge(charge) {
    if (this.handle === 0n || typeof this.e.mtx_set_throw_charge !== 'function') return;
    this.e.mtx_set_throw_charge(this.handle, clamp(charge, 0, 1));
  }

  dropHeld() {
    if (this.handle === 0n || typeof this.e.mtx_drop_held !== 'function') return;
    this.e.mtx_drop_held(this.handle);
  }

  setTimeScale(scale) {
    if (this.handle === 0n || typeof this.e.mtx_set_time_scale !== 'function') return;
    this.e.mtx_set_time_scale(this.handle, clamp(scale, 0, 2.0));
  }

  setBulletTime(on) {
    if (this.handle === 0n || typeof this.e.mtx_set_bullet_time !== 'function') return;
    this.e.mtx_set_bullet_time(this.handle, on ? 1 : 0);
  }

  setNeoBoost(on) {
    if (this.handle === 0n || typeof this.e.mtx_set_neo_boost !== 'function') return;
    this.e.mtx_set_neo_boost(this.handle, on ? 1 : 0);
  }

  setRewinding(on) {
    if (this.handle === 0n || typeof this.e.mtx_set_rewinding !== 'function') return;
    this.e.mtx_set_rewinding(this.handle, on ? 1 : 0);
  }

  scrubHistory(cursor) {
    if (this.handle === 0n || typeof this.e.mtx_scrub_history !== 'function') return;
    this.e.mtx_scrub_history(this.handle, cursor >>> 0);
  }

  setPaused(paused) {
    if (this.handle === 0n || typeof this.e.mtx_set_paused !== 'function') return;
    this.e.mtx_set_paused(this.handle, paused ? 1 : 0);
  }

  forkTimeline() {
    if (this.handle === 0n || typeof this.e.mtx_fork_timeline !== 'function') return 0;
    return this.e.mtx_fork_timeline(this.handle) >>> 0;
  }

  switchBranch(branchIdx) {
    if (this.handle === 0n || typeof this.e.mtx_switch_branch !== 'function') return 0;
    return this.e.mtx_switch_branch(this.handle, branchIdx >>> 0) >>> 0;
  }

  clearForks() {
    if (this.handle === 0n || typeof this.e.mtx_clear_forks !== 'function') return;
    this.e.mtx_clear_forks(this.handle);
  }

  fireVolley() {
    if (this.handle === 0n || typeof this.e.mtx_fire_volley !== 'function') return;
    this.e.mtx_fire_volley(this.handle);
  }

  spawnProp(role) {
    if (this.handle === 0n || typeof this.e.mtx_spawn_prop !== 'function') return;
    this.e.mtx_spawn_prop(this.handle, role >>> 0);
  }

  spawnAgent() {
    if (this.handle === 0n || typeof this.e.mtx_spawn_agent !== 'function') return 0;
    return this.e.mtx_spawn_agent(this.handle) >>> 0;
  }

  rebuildTowers() {
    if (this.handle === 0n || typeof this.e.mtx_rebuild_towers !== 'function') return;
    this.e.mtx_rebuild_towers(this.handle);
  }

  setHighlight(entityIdx) {
    if (this.handle === 0n || typeof this.e.mtx_set_highlight !== 'function') return;
    this.e.mtx_set_highlight(this.handle, entityIdx | 0);
  }

  dash(dirX, dirZ) {
    if (this.handle === 0n || typeof this.e.mtx_dash !== 'function') return 0;
    return this.e.mtx_dash(this.handle, dirX, dirZ) >>> 0;
  }

  shockwave() {
    if (this.handle === 0n || typeof this.e.mtx_shockwave !== 'function') return 0;
    return this.e.mtx_shockwave(this.handle) >>> 0;
  }

  setJumpHold(held) {
    if (this.handle === 0n || typeof this.e.mtx_set_jump_hold !== 'function') return;
    this.e.mtx_set_jump_hold(this.handle, held ? 1 : 0);
  }

  punch(ax, ay, az) {
    if (this.handle === 0n || typeof this.e.mtx_punch !== 'function') return 0;
    return this.e.mtx_punch(this.handle, ax, ay, az) >>> 0;
  }

  kick(ax, ay, az) {
    if (this.handle === 0n || typeof this.e.mtx_kick !== 'function') return 0;
    return this.e.mtx_kick(this.handle, ax, ay, az) >>> 0;
  }

  readPlayerAction() {
    if (this.handle === 0n || typeof this.e.mtx_read_player_action !== 'function') return this.playerAction;
    const av = this.playerActionBuf.f32View(PLAYER_ACTION_LEN);
    const n = this.e.mtx_read_player_action(this.handle, this.playerActionBuf.ptr, PLAYER_ACTION_LEN) >>> 0;
    if (n > 0) this.playerAction.set(av.subarray(0, Math.min(n, PLAYER_ACTION_LEN)));
    return this.playerAction;
  }

  _pullPlane(countFn, readFn, buf, stride, currentArr) {
    if (typeof readFn !== 'function') return { arr: currentArr, count: 0 };
    const rawCount = typeof countFn === 'function' ? (countFn(this.handle) >>> 0) : 0;
    if (rawCount === 0 && typeof countFn === 'function') {
      return { arr: currentArr, count: 0 };
    }
    const capFloats = Math.max(rawCount * stride, stride);
    const view = buf.f32View(capFloats);
    const written = readFn(this.handle, buf.ptr, capFloats) >>> 0;
    if (written === 0) return { arr: currentArr, count: 0 };
    const out = currentArr.length === written ? currentArr : new Float32Array(written);
    out.set(view.subarray(0, Math.min(written, capFloats)));
    return { arr: out, count: Math.floor(written / stride) };
  }

  pullFrame() {
    if (this.handle === 0n) return;
    const b = this._pullPlane(this.e.mtx_body_count, this.e.mtx_read_bodies, this.bodiesBuf, BODY_STRIDE, this.bodies);
    this.bodies = b.arr;
    this.bodyCount = b.count;

    if (typeof this.e.mtx_read_player === 'function') {
      const pv = this.playerBuf.f32View(PLAYER_STRIDE);
      const n = this.e.mtx_read_player(this.handle, this.playerBuf.ptr, PLAYER_STRIDE) >>> 0;
      if (n > 0) this.player.set(pv.subarray(0, Math.min(n, PLAYER_STRIDE)));
    }

    const gp = this._pullPlane(this.e.mtx_ghost_player_count, this.e.mtx_read_ghost_players, this.ghostPlayersBuf, GHOST_PLAYER_STRIDE, this.ghostPlayers);
    this.ghostPlayers = gp.arr;
    this.ghostPlayerCount = gp.count;

    const gb = this._pullPlane(this.e.mtx_ghost_body_count, this.e.mtx_read_ghost_bodies, this.ghostBodiesBuf, GHOST_BODY_STRIDE, this.ghostBodies);
    this.ghostBodies = gb.arr;
    this.ghostBodyCount = gb.count;

    const tr = this._pullPlane(this.e.mtx_trail_count, this.e.mtx_read_trails, this.trailsBuf, TRAIL_STRIDE, this.trails);
    this.trails = tr.arr;
    this.trailCount = tr.count;

    if (typeof this.e.mtx_read_telemetry === 'function') {
      const tv = this.telBuf.f32View(TELEMETRY_LEN);
      const n = this.e.mtx_read_telemetry(this.handle, this.telBuf.ptr, TELEMETRY_LEN) >>> 0;
      if (n > 0) this.telemetry.set(tv.subarray(0, Math.min(n, TELEMETRY_LEN)));
    }

    this.readPlayerAction();

    if (typeof this.e.mtx_agent_count === 'function' && typeof this.e.mtx_read_agents === 'function') {
      const ag = this._pullPlane(this.e.mtx_agent_count, this.e.mtx_read_agents, this.agentsBuf, AGENT_STRIDE, this.agents);
      this.agents = ag.arr;
      this.agentCount = ag.count;
    } else {
      this.agentCount = 0;
    }
  }

  readAudioCues() {
    if (this.handle === 0n || typeof this.e.mtx_read_audio_cues !== 'function') return [];
    const rawCount = typeof this.e.mtx_audio_cue_count === 'function'
      ? (this.e.mtx_audio_cue_count(this.handle) >>> 0)
      : 0;
    if (rawCount === 0) return [];
    const capFloats = Math.max(rawCount * AUDIO_CUE_STRIDE, AUDIO_CUE_STRIDE);
    const view = this.audioBuf.f32View(capFloats);
    const written = this.e.mtx_read_audio_cues(this.handle, this.audioBuf.ptr, capFloats) >>> 0;
    if (written === 0) return [];
    return Array.from(view.subarray(0, Math.min(written, capFloats)));
  }

  _readUtf8(fn, extraArgs = []) {
    const need = fn(this.handle, ...extraArgs, 0, 0) >>> 0;
    if (need === 0) return '';
    this.utf8Buf.u8View(need);
    const read = fn(this.handle, ...extraArgs, this.utf8Buf.ptr, need) >>> 0;
    if (read === 0) return '';
    return this._utf8Dec.decode(new Uint8Array(this.e.memory.buffer, this.utf8Buf.ptr, Math.min(read, need)));
  }

  readBranchesJson() {
    if (this.handle === 0n || typeof this.e.mtx_read_branches_json !== 'function') return null;
    try {
      const raw = this._readUtf8(this.e.mtx_read_branches_json, []);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed;
    } catch {
      return null;
    }
  }

  scriptSetEnabled(slotId, enabled) {
    if (this.handle === 0n || typeof this.e.mtx_script_set_enabled !== 'function') return false;
    return (this.e.mtx_script_set_enabled(this.handle, slotId >>> 0, enabled ? 1 : 0) >>> 0) === 1;
  }

  scriptUpsert(slotId, enabled, src) {
    if (this.handle === 0n || typeof this.e.mtx_script_set_source !== 'function') return false;
    const bytes = this._utf8Enc.encode(String(src ?? ''));
    const view = this.utf8Buf.u8View(Math.max(bytes.length, 1));
    if (bytes.length > 0) view.set(bytes);
    return (this.e.mtx_script_set_source(this.handle, slotId >>> 0, enabled ? 1 : 0, this.utf8Buf.ptr, bytes.length) >>> 0) === 1;
  }

  scriptReadSource(slotId) {
    if (this.handle === 0n || typeof this.e.mtx_script_get_source !== 'function') return '';
    try {
      return this._readUtf8(this.e.mtx_script_get_source, [slotId >>> 0]);
    } catch {
      return '';
    }
  }

  scriptReadStatus() {
    if (this.handle === 0n || typeof this.e.mtx_script_read_status !== 'function') return null;
    try {
      const raw = this._readUtf8(this.e.mtx_script_read_status, []);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  destroy() {
    if (this.handle !== 0n && typeof this.e.mtx_destroy === 'function') {
      this.e.mtx_destroy(this.handle);
      this.handle = 0n;
    }
    this.bodiesBuf.free();
    this.playerBuf.free();
    this.ghostPlayersBuf.free();
    this.ghostBodiesBuf.free();
    this.trailsBuf.free();
    this.telBuf.free();
    this.audioBuf.free();
    this.playerActionBuf.free();
    this.agentsBuf.free();
    this.utf8Buf.free();
  }
}

// ── Smooth 3rd-Person Orbit Camera following Neo ─────────────────────────────

class ThirdPersonCamera {
  constructor() {
    this.reset();
    this.pos = [0, 2.5, 5.2];
    this.target = [0, 1.35, 0];
    this.fovDeg = 46;
  }

  reset() {
    this.yaw = 0.0;
    this.wantYaw = 0.0;
    this.pitch = -0.18;
    this.wantPitch = -0.18;
    this.dist = 5.4;
    this.wantDist = 5.4;
    this.feetOffset = 0.92;
    this.shake = 0.0;
    this.shakePhase = 0.0;
  }

  addShake(amount) {
    this.shake = Math.min(1.0, this.shake + Math.max(0, amount));
  }

  onDrag(dx, dy) {
    this.wantYaw -= dx * 0.0058;
    this.wantPitch = clamp(this.wantPitch - dy * 0.0046, -1.05, 0.42);
  }

  onWheel(deltaY) {
    this.wantDist = clamp(this.wantDist * Math.exp(deltaY * 0.0012), 2.4, 13.5);
  }

  update(dt, player, bulletTimeAmt, sprintAmt = 0) {
    const a = 1 - Math.exp(-12 * dt);
    this.yaw += (this.wantYaw - this.yaw) * a;
    this.pitch += (this.wantPitch - this.pitch) * a;
    const targetDist = this.wantDist - bulletTimeAmt * 0.72;
    this.dist += (targetDist - this.dist) * a;
    const wantFov = 46 + clamp(sprintAmt, 0, 1) * 5.0 - bulletTimeAmt * 3.5;
    this.fovDeg += (wantFov - this.fovDeg) * (1 - Math.exp(-7 * dt));

    // Exponentially damped micro camera recoil/shake
    this.shake = Math.max(0, this.shake * Math.exp(-9.5 * dt));
    this.shakePhase += dt * 42.0;
    const shMag = this.shake * this.shake * 0.16;
    const shX = Math.sin(this.shakePhase * 1.13) * shMag;
    const shY = Math.cos(this.shakePhase * 1.71) * shMag * 0.85;

    const px = player ? player[0] : 0;
    const py = player ? player[1] : 0.92;
    const pz = player ? player[2] : 0;
    const grounded = player ? player[9] > 0.5 : true;
    if (grounded && this.feetOffset === 0.92 && py < 0.35) {
      this.feetOffset = 0.0;
    }
    const baseY = py - this.feetOffset;

    // Subtle right over-the-shoulder framing so Neo never blocks the center reticle
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);
    const wantTx = px + rightX * 0.42;
    const wantTy = baseY + 1.52;
    const wantTz = pz + rightZ * 0.42;

    const ta = 1 - Math.exp(-14 * dt);
    this.target[0] += (wantTx - this.target[0]) * ta;
    this.target[1] += (wantTy - this.target[1]) * ta;
    this.target[2] += (wantTz - this.target[2]) * ta;

    const cp = Math.cos(this.pitch);
    const fx = -Math.sin(this.yaw) * cp;
    const fy = Math.sin(this.pitch);
    const fz = -Math.cos(this.yaw) * cp;

    this.pos[0] = this.target[0] - fx * this.dist + rightX * shX;
    this.pos[1] = Math.max(0.32, this.target[1] - fy * this.dist + shY);
    this.pos[2] = this.target[2] - fz * this.dist + rightZ * shX;
  }

  forwardDir() {
    const cp = Math.cos(this.pitch);
    return [-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp];
  }

  matrices(aspect) {
    const view = mat4LookAt(this.pos, this.target, [0, 1, 0]);
    const proj = mat4Perspective((this.fovDeg * Math.PI) / 180, Math.max(0.1, aspect), 0.1, 140.0);
    const viewProj = mat4Mul(proj, view);
    const invViewProj = mat4Invert(viewProj);
    return { viewProj, invViewProj };
  }
}

// ── Ray Aiming (Crosshair -> Props) ──────────────────────────────────────────

function qRotateConj(qx, qy, qz, qw, vx, vy, vz) {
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
  return t > 0.1 ? t : -1;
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
  return tmin > 0.1 ? tmin : tmax > 0.1 ? tmax : -1;
}

function raycastFromCamera(cam, sim) {
  const ro = cam.pos;
  const rd = cam.forwardDir();
  let bestIdx = -1;
  let bestEntityId = -1;
  let bestRole = -1;
  let bestT = Infinity;

  const avail = Math.min(sim.bodyCount, Math.floor(sim.bodies.length / BODY_STRIDE));
  for (let i = 0; i < avail; i++) {
    const o = i * BODY_STRIDE;
    const role = Math.round(sim.bodies[o + 11] || 0);
    if (role === 0 || role === 1 || role === ROLE_LADDER || role === ROLE_WALL) continue; // Ignore static arena geometry for grabbing
    const px = sim.bodies[o], py = sim.bodies[o + 1], pz = sim.bodies[o + 2];
    const qx = sim.bodies[o + 3], qy = sim.bodies[o + 4], qz = sim.bodies[o + 5], qw = sim.bodies[o + 6];
    const ql = Math.hypot(qx, qy, qz, qw) || 1;
    const lro = qRotateConj(qx / ql, qy / ql, qz / ql, qw / ql, ro[0] - px, ro[1] - py, ro[2] - pz);
    const lrd = qRotateConj(qx / ql, qy / ql, qz / ql, qw / ql, rd[0], rd[1], rd[2]);
    const hx = Math.max(0.12, sim.bodies[o + 7] || 0.25);
    const hy = Math.max(0.12, sim.bodies[o + 8] || 0.25);
    const hz = Math.max(0.12, sim.bodies[o + 9] || 0.25);
    const shapeKind = Math.round(sim.bodies[o + 10] || 0);
    const t = shapeKind === 1
      ? raySphereHit(lro, lrd, Math.max(hx, hy, hz) * 1.25)
      : rayAabbHit(lro, lrd, hx * 1.18, hy * 1.18, hz * 1.18);
    if (t > 0 && t < bestT && t < 50.0) {
      bestT = t;
      bestIdx = i;
      bestEntityId = Math.round(sim.bodies[o + 15] ?? i);
      bestRole = role;
    }
  }
  const hitDist = Number.isFinite(bestT) ? bestT : 16.0;
  return {
    bodyIdx: bestIdx,
    entityId: bestEntityId,
    role: bestRole,
    aimPoint: [ro[0] + rd[0] * hitDist, ro[1] + rd[1] * hitDist, ro[2] + rd[2] * hitDist],
    aimDir: rd,
  };
}

// ── Boot ─────────────────────────────────────────────────────────────────────

async function boot() {
  const canvas = document.getElementById('matrix-canvas');
  const banner = document.getElementById('status-banner');
  const setBanner = (msg, isErr = false) => {
    if (!banner) return;
    banner.textContent = msg;
    banner.classList.toggle('error', isErr);
    banner.classList.toggle('hidden', !msg);
  };

  if (!canvas) return;
  if (!navigator.gpu) {
    setBanner('WebGPU is required for Matrix Time Playground. Open in Chrome, Edge, Arc, or Safari 26+.', true);
    return;
  }

  setBanner('Initializing Matrix Construct (WASM + WebGPU)…');
  let sim = null;
  let renderer = null;
  try {
    const [wasmMod, gpu] = await Promise.all([
      MatrixWasm.load('/matrix.wasm'),
      (async () => {
        const r = new MatrixWebGPURenderer(canvas);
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

  const cam = new ThirdPersonCamera();
  const audio = new MatrixAudioEngine({ muted: false, volume: 0.58 });

  // Async GLB skeletal rig loading (procedural Neo fallback runs seamlessly until loaded)
  /** @type {any} */
  let neoAnimator = null;
  /** @type {any[]} */
  let ghostAnimators = [];
  const ghostPoses = new Array(MAX_GHOST_NEOS).fill(null);
  /** @type {any[]} */
  let agentAnimators = [];
  const agentPoses = new Array(MAX_AGENTS).fill(null);

  (async () => {
    try {
      const res = await fetch('/neo_rig.glb', { cache: 'force-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching /neo_rig.glb`);
      const buf = await res.arrayBuffer();
      const rig = parseGlbRig(buf);
      if (renderer.setRigAsset(rig)) {
        neoAnimator = createRigAnimator(rig);
        ghostAnimators = Array.from({ length: MAX_GHOST_NEOS }, () => createRigAnimator(rig));
        agentAnimators = Array.from({ length: MAX_AGENTS }, () => createRigAnimator(rig));
      }
    } catch (err) {
      console.warn('Matrix GLB rig load failed; using procedural fallback:', err);
    }
  })();

  const state = {
    paused: false,
    bulletTimeOn: false,
    neoBoost: true,
    rewinding: false,
    timeScale: 1.0,
    panelOpen: window.innerWidth > 820,
    debugOpen: false,
    chargingThrow: false,
    throwCharge: 0,
    jumpHeld: false,
    pointerLocked: false,
    scrubbing: false,
    lastAimEntityId: -1,
    lastAimPoint: [0, 1.5, -6],
    lastMoveX: 0,
    lastMoveZ: -1,
    lastDashAt: -10,
    dashVisual: 0,
    prevAcroKind: 0,
    prevRagdoll: false,
    prevGrounded: true,
    prevVy: 0,
    lastBranchesPoll: 0,
    lastStatusPoll: 0,
    branchesData: null,
    selectedBodyIdx: -1,
    seenPackedAgentMask: false,
    prevAgentStates: new Map(),
  };
  document.body.classList.toggle('panel-collapsed', !state.panelOpen);

  // Input keys
  const keys = new Set();
  const touchInput = { x: 0, z: 0, sprint: false };
  let jumpQueued = false;

  // DOM refs
  const statFps = document.getElementById('stat-fps');
  const statTime = document.getElementById('stat-time');
  const statBranch = document.getElementById('stat-branch');
  const statProps = document.getElementById('stat-props');
  const statAgents = document.getElementById('stat-agents');
  const statKills = document.getElementById('stat-kills');
  const statEnt = document.getElementById('stat-entities');
  const btnAudio = document.getElementById('btn-audio');

  const retEl = document.getElementById('reticle');
  const retPrompt = document.getElementById('reticle-prompt');
  const retChargeArc = document.getElementById('reticle-charge-arc');
  const lockHint = document.getElementById('lock-hint');
  const ragdollBanner = document.getElementById('ragdoll-banner');
  const ladderPrompt = document.getElementById('ladder-prompt');

  // Timeline strip refs
  const tlStrip = document.getElementById('timeline-strip');
  const tlRewindBtn = document.getElementById('tl-rewind');
  const tlSlowBtn = document.getElementById('tl-slow');
  const tlForkBtn = document.getElementById('tl-fork');
  const tlScrub = document.getElementById('tl-scrub');
  const tlTimeReadout = document.getElementById('tl-time-readout');
  const tlMarkers = document.getElementById('tl-markers');
  const tlBranches = document.getElementById('tl-branches');

  // Right control panel refs
  const cpClose = document.getElementById('btn-close-panel');
  const cpScaleSlider = document.getElementById('cp-scale-slider');
  const cpScaleVal = document.getElementById('cp-scale-val');
  const presetBtns = Array.from(document.querySelectorAll('[data-preset-scale]'));
  const btnNeoBoost = document.getElementById('btn-neo-boost');
  const btnFork = document.getElementById('btn-fork');
  const btnRewind = document.getElementById('btn-rewind');
  const btnClearForks = document.getElementById('btn-clear-forks');
  const btnPunch = document.getElementById('btn-punch');
  const btnKick = document.getElementById('btn-kick');
  const btnDash = document.getElementById('btn-dash');
  const btnShockwave = document.getElementById('btn-shockwave');
  const btnVolley = document.getElementById('btn-volley');
  const btnSpawnAgent = document.getElementById('btn-spawn-agent');
  const btnSpawnCrate = document.getElementById('btn-spawn-crate');
  const btnSpawnOrb = document.getElementById('btn-spawn-orb');
  const btnSpawnKatana = document.getElementById('btn-spawn-katana');
  const btnRebuild = document.getElementById('btn-rebuild');
  const btnReset = document.getElementById('btn-reset');

  // Bottom HUD refs
  const btnPause = document.getElementById('btn-pause');
  const btnPanel = document.getElementById('btn-panel');
  const btnDebug = document.getElementById('btn-debug');
  const debugPanelEl = document.getElementById('debug-panel');
  const debugResizer = document.getElementById('debug-resizer');

  // ECS World Explorer Bridge + Debug Panel
  const ecsBridge = createWasmEcsBridge({
    getExports: () => (sim ? sim.e : null),
    getHandle: () => (sim ? sim.handle : 0n),
    prefix: 'mtx_',
    onMutated: () => {
      try { sim.pullFrame(); } catch {}
    },
  });

  let cachedStatus = sim.scriptReadStatus();

  const debugPanel = debugPanelEl
    ? new MatrixDebugPanel({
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
        onSelectBody: (idx) => {
          state.selectedBodyIdx = idx;
          if (idx >= 0 && idx < sim.bodyCount) {
            const eid = Math.round(sim.bodies[idx * BODY_STRIDE + 15] ?? idx);
            sim.setHighlight(eid);
          } else {
            sim.setHighlight(-1);
          }
        },
        onClose: () => setDebugOpen(false),
      })
    : null;
  if (cachedStatus && debugPanel) debugPanel.updateScriptStatus(cachedStatus);

  const syncAudioButton = () => {
    if (!btnAudio) return;
    const muted = audio.isMuted();
    btnAudio.classList.toggle('muted', muted);
    btnAudio.setAttribute('aria-pressed', muted ? 'false' : 'true');
  };

  const syncControls = () => {
    if (btnPause) btnPause.textContent = state.paused ? 'Play' : 'Pause';
    if (btnPanel) btnPanel.classList.toggle('active', state.panelOpen);
    if (btnDebug) btnDebug.classList.toggle('active', state.debugOpen);
    if (tlSlowBtn) tlSlowBtn.classList.toggle('active', state.bulletTimeOn);
    if (tlRewindBtn) tlRewindBtn.classList.toggle('active', state.rewinding);
    if (btnRewind) btnRewind.classList.toggle('active', state.rewinding);
    if (btnNeoBoost) {
      btnNeoBoost.classList.toggle('active', state.neoBoost);
      btnNeoBoost.textContent = state.neoBoost ? 'Neo Boost: ON' : 'Neo Boost: OFF';
    }
    if (cpScaleSlider) cpScaleSlider.value = state.timeScale.toFixed(2);
    if (cpScaleVal) cpScaleVal.textContent = `${state.timeScale.toFixed(2)}x`;
    for (const b of presetBtns) {
      const s = Number(b.getAttribute('data-preset-scale'));
      b.classList.toggle('active', Math.abs(s - state.timeScale) < 0.02);
    }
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
    debugPanel?.setOpen(state.debugOpen);
    if (state.debugOpen) {
      cachedStatus = sim.scriptReadStatus();
      if (cachedStatus) debugPanel?.updateScriptStatus(cachedStatus);
    }
    renderer.resize();
    syncControls();
  };

  const setBulletTime = (on) => {
    const next = Boolean(on);
    if (next !== state.bulletTimeOn) {
      state.bulletTimeOn = next;
      sim.setBulletTime(next);
      if (next) audio.triggerEffect(AUDIO_CUE_TIME_SLOW, 0.9, 0.14);
      state.timeScale = next ? 0.14 : 1.0;
      syncControls();
    }
  };

  const setRewinding = (on) => {
    const next = Boolean(on);
    if (next !== state.rewinding) {
      state.rewinding = next;
      sim.setRewinding(next);
      syncControls();
    }
  };

  const doFork = () => {
    audio.unlock();
    sim.forkTimeline();
    renderer.triggerForkPulse(sim.player[0] || 0, sim.player[2] || 0);
    cam.addShake(0.45);
    audio.triggerEffect(AUDIO_CUE_FORK_SPLIT, 0.95, 1.0);
    state.lastBranchesPoll = 0;
    refreshBranches();
  };

  const doDash = () => {
    audio.unlock();
    const nowSec = performance.now() * 0.001;
    if (nowSec - state.lastDashAt < DASH_COOLDOWN_SEC) return;
    let dx = state.lastMoveX;
    let dz = state.lastMoveZ;
    const dl = Math.hypot(dx, dz);
    if (dl > 0.05) {
      dx /= dl;
      dz /= dl;
    } else {
      dx = -Math.sin(cam.yaw);
      dz = -Math.cos(cam.yaw);
    }
    sim.dash(dx, dz);
    state.lastDashAt = nowSec;
    state.dashVisual = 1.0;
    renderer.triggerShockwave(sim.player[0] || 0, sim.player[2] || 0, 3.8, 0.36, 1);
    cam.addShake(0.32);
    audio.playDash(0.82);
  };

  const doShockwave = () => {
    audio.unlock();
    sim.shockwave();
    renderer.triggerShockwave(sim.player[0] || 0, sim.player[2] || 0, 9.2, 0.72, 0);
    cam.addShake(0.72);
    audio.playShockwave(0.96);
  };

  const doPunch = () => {
    audio.unlock();
    const [ax, ay, az] = cam.forwardDir();
    const holdRaw = sim.player[12] || 0;
    const holdingKatana = holdRaw > 1.5;
    const holding = holdRaw > 0.5 && !holdingKatana;
    if (holding) {
      const [px, py, pz] = state.lastAimPoint;
      sim.grabOrThrow(px, py, pz, 0.85);
      sim.setThrowCharge(0);
      state.chargingThrow = false;
      state.throwCharge = 0;
      cam.addShake(0.42);
      return;
    }
    const hits = sim.punch(ax, ay, az);
    const combo = Math.round(sim.playerAction[6] || 0);
    if (holdingKatana) {
      cam.addShake(hits > 0 ? 0.46 : 0.18);
      audio.playKatanaSlash(hits, combo);
    } else {
      cam.addShake(hits > 0 ? 0.38 : 0.14);
      audio.playPunch(hits, combo);
    }
    if (hits > 0) {
      const rx = (sim.player[0] || 0) + ax * (holdingKatana ? 1.7 : 1.4);
      const rz = (sim.player[2] || 0) + az * (holdingKatana ? 1.7 : 1.4);
      renderer.triggerShockwave(rx, rz, holdingKatana ? 4.2 : 3.4, 0.34, holdingKatana ? 1 : 0);
      if (sim.ghostPlayerCount > 0) {
        renderer.triggerShockwave(rx, rz, 4.8, 0.48, 1);
      }
    }
  };

  const doKick = () => {
    audio.unlock();
    const [ax, ay, az] = cam.forwardDir();
    const grounded = (sim.player[9] || 0) > 0.5;
    const hits = sim.kick(ax, ay, az);
    cam.addShake(hits > 0 ? 0.52 : 0.22);
    audio.playKick(hits, !grounded);
    if (hits > 0) {
      const rx = (sim.player[0] || 0) + ax * 1.8;
      const rz = (sim.player[2] || 0) + az * 1.8;
      renderer.triggerShockwave(rx, rz, 4.6, 0.44, 1);
      if (sim.ghostPlayerCount > 0) {
        renderer.triggerShockwave(rx, rz, 6.2, 0.56, 0);
      }
    }
  };

  // Cached DOM nodes for smooth, zero-thrash multi-fork scrubber spans & cursor dots
  const markerCache = {
    brCount: -1,
    activeBr: -1,
    sig: '',
    forkCursors: /** @type {number[]} */ ([]),
    ticks: /** @type {HTMLElement[]} */ ([]),
    spans: /** @type {HTMLElement[]} */ ([]),
    dots: /** @type {HTMLElement[]} */ ([]),
  };

  const updateBranchMarkers = (histLen, histCur, activeBr) => {
    if (!tlMarkers) return;
    const maxFrame = Math.max(1, histLen - 1);
    const curPct = clamp((histCur / maxFrame) * 100, 0, 100);
    const n = markerCache.spans.length;
    for (let i = 0; i < n; i++) {
      const fk = markerCache.forkCursors[i] || 0;
      const forkPct = fk > 0 ? clamp((fk / maxFrame) * 100, 0, 100) : 0;
      const tick = markerCache.ticks[i];
      if (tick) tick.style.left = `${forkPct.toFixed(2)}%`;

      const span = markerCache.spans[i];
      if (span) {
        span.style.left = `${forkPct.toFixed(2)}%`;
        span.style.width = `${Math.max(0.8, 100 - forkPct).toFixed(2)}%`;
        span.classList.toggle('active', i === activeBr);
      }

      const dot = markerCache.dots[i];
      if (dot) {
        const dotPct = clamp(curPct, forkPct, 100);
        dot.style.left = `${dotPct.toFixed(2)}%`;
        dot.classList.toggle('active', i === activeBr);
        dot.style.opacity = curPct + 0.5 >= forkPct ? '0.96' : '0.32';
      }
    }
  };

  const renderBranchesUi = () => {
    if (!tlBranches) return;
    const tel = sim.telemetry;
    const activeBr = Math.round(tel[5] || 0);
    const brCount = Math.max(1, Math.min(4, Math.round(tel[6] || 1)));
    const histLen = Math.max(1, Math.round(tel[7] || 1));
    const histCur = Math.round(tel[8] || 0);

    const jsonList = Array.isArray(state.branchesData)
      ? state.branchesData
      : (state.branchesData && Array.isArray(state.branchesData.branches) ? state.branchesData.branches : null);

    const forkCursors = [];
    const labels = [];
    for (let i = 0; i < brCount; i++) {
      const meta = jsonList && jsonList[i] ? jsonList[i] : null;
      const colorInfo = BRANCH_COLORS[i % BRANCH_COLORS.length];
      labels.push(meta && meta.label ? String(meta.label) : colorInfo.label);
      const fk = meta && Number.isFinite(meta.forkCursor)
        ? meta.forkCursor
        : (meta && Number.isFinite(meta.fork_cursor) ? meta.fork_cursor : 0);
      forkCursors.push(Math.max(0, fk));
    }

    const sig = `${brCount}:${activeBr}:${labels.join(',')}:${forkCursors.join(',')}`;
    if (sig !== markerCache.sig) {
      markerCache.sig = sig;
      markerCache.brCount = brCount;
      markerCache.activeBr = activeBr;
      markerCache.forkCursors = forkCursors;
      markerCache.ticks = [];
      markerCache.spans = [];
      markerCache.dots = [];

      tlBranches.innerHTML = '';
      if (tlMarkers) tlMarkers.innerHTML = '';

      for (let i = 0; i < brCount; i++) {
        const colorInfo = BRANCH_COLORS[i % BRANCH_COLORS.length];
        const fk = forkCursors[i];

        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = i === activeBr ? 'tl-branch-pill active' : 'tl-branch-pill';
        pill.style.setProperty('--br-col', colorInfo.hex);

        const dot = document.createElement('span');
        dot.className = 'tl-br-dot';
        const lbl = document.createElement('span');
        lbl.textContent = labels[i];
        pill.appendChild(dot);
        pill.appendChild(lbl);

        pill.title = fk > 0
          ? `Branch ${colorInfo.label} (forked @ frame ${fk})`
          : `Switch to Branch ${colorInfo.label} (${i + 1})`;

        pill.addEventListener('click', () => {
          audio.unlock();
          sim.switchBranch(i);
          state.lastBranchesPoll = 0;
          refreshBranches();
        });
        tlBranches.appendChild(pill);

        if (tlMarkers) {
          // Stagger rows cleanly so all 1..4 branch spans & cursor dots stay readable
          const rowTopPct = brCount === 1
            ? 50
            : 18 + (i / Math.max(1, brCount - 1)) * 64;

          const tick = document.createElement('span');
          tick.className = 'tl-fork-tick';
          tick.style.background = colorInfo.hex;
          tick.style.display = fk > 0 ? 'block' : 'none';
          tlMarkers.appendChild(tick);

          const span = document.createElement('span');
          span.className = i === activeBr ? 'tl-branch-span active' : 'tl-branch-span';
          span.style.background = colorInfo.hex;
          span.style.top = `calc(${rowTopPct.toFixed(1)}% - 1px)`;
          tlMarkers.appendChild(span);

          const cDot = document.createElement('span');
          cDot.className = i === activeBr ? 'tl-cursor-dot active' : 'tl-cursor-dot';
          cDot.style.background = colorInfo.hex;
          cDot.style.setProperty('--dot-col', colorInfo.hex);
          cDot.style.top = `${rowTopPct.toFixed(1)}%`;
          tlMarkers.appendChild(cDot);

          markerCache.ticks.push(tick);
          markerCache.spans.push(span);
          markerCache.dots.push(cDot);
        }
      }
    } else {
      markerCache.forkCursors = forkCursors;
    }

    updateBranchMarkers(histLen, histCur, activeBr);
  };

  const refreshBranches = () => {
    state.branchesData = sim.readBranchesJson();
    renderBranchesUi();
  };

  // Resizable debug panel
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

  // Timeline strip wiring
  tlSlowBtn?.addEventListener('click', () => { audio.unlock(); setBulletTime(!state.bulletTimeOn); });
  tlForkBtn?.addEventListener('click', doFork);
  if (tlRewindBtn) {
    const startR = (e) => { e.preventDefault(); audio.unlock(); setRewinding(true); };
    const endR = () => setRewinding(false);
    tlRewindBtn.addEventListener('pointerdown', startR);
    tlRewindBtn.addEventListener('pointerup', endR);
    tlRewindBtn.addEventListener('pointercancel', endR);
    tlRewindBtn.addEventListener('pointerleave', endR);
  }
  if (tlScrub) {
    tlScrub.addEventListener('pointerdown', () => { state.scrubbing = true; });
    tlScrub.addEventListener('pointerup', () => { state.scrubbing = false; });
    tlScrub.addEventListener('pointercancel', () => { state.scrubbing = false; });
    tlScrub.addEventListener('change', () => { state.scrubbing = false; });
    tlScrub.addEventListener('input', () => {
      audio.unlock();
      state.scrubbing = true;
      sim.scrubHistory(Number(tlScrub.value) >>> 0);
      sim.pullFrame();
    });
  }

  // Control panel wiring
  btnAudio?.addEventListener('click', () => {
    audio.unlock();
    audio.setMuted(!audio.isMuted());
    syncAudioButton();
  });
  cpClose?.addEventListener('click', () => setPanelOpen(false));
  btnPanel?.addEventListener('click', () => setPanelOpen(!state.panelOpen));
  btnDebug?.addEventListener('click', () => setDebugOpen(!state.debugOpen));
  btnPause?.addEventListener('click', () => {
    state.paused = !state.paused;
    sim.setPaused(state.paused);
    syncControls();
  });

  cpScaleSlider?.addEventListener('input', () => {
    audio.unlock();
    const s = Number(cpScaleSlider.value);
    state.timeScale = s;
    state.bulletTimeOn = s < 0.45;
    sim.setTimeScale(s);
    syncControls();
  });
  for (const b of presetBtns) {
    b.addEventListener('click', () => {
      audio.unlock();
      const s = Number(b.getAttribute('data-preset-scale'));
      state.timeScale = s;
      state.bulletTimeOn = s < 0.45 && s > 0;
      sim.setTimeScale(s);
      if (s < 0.45) audio.triggerEffect(AUDIO_CUE_TIME_SLOW, 0.8, s);
      syncControls();
    });
  }
  btnNeoBoost?.addEventListener('click', () => {
    audio.unlock();
    state.neoBoost = !state.neoBoost;
    sim.setNeoBoost(state.neoBoost);
    syncControls();
  });
  btnFork?.addEventListener('click', doFork);
  if (btnRewind) {
    btnRewind.addEventListener('pointerdown', (e) => { e.preventDefault(); audio.unlock(); setRewinding(true); });
    btnRewind.addEventListener('pointerup', () => setRewinding(false));
    btnRewind.addEventListener('pointercancel', () => setRewinding(false));
    btnRewind.addEventListener('pointerleave', () => setRewinding(false));
  }
  btnClearForks?.addEventListener('click', () => {
    audio.unlock();
    sim.clearForks();
    state.lastBranchesPoll = 0;
    refreshBranches();
  });
  btnPunch?.addEventListener('click', doPunch);
  btnKick?.addEventListener('click', doKick);
  btnDash?.addEventListener('click', doDash);
  btnShockwave?.addEventListener('click', doShockwave);
  btnVolley?.addEventListener('click', () => {
    audio.unlock();
    sim.fireVolley();
    cam.addShake(0.30);
  });
  btnSpawnAgent?.addEventListener('click', () => {
    audio.unlock();
    sim.spawnAgent();
  });
  btnSpawnCrate?.addEventListener('click', () => { audio.unlock(); sim.spawnProp(2); });
  btnSpawnOrb?.addEventListener('click', () => { audio.unlock(); sim.spawnProp(3); });
  btnSpawnKatana?.addEventListener('click', () => { audio.unlock(); sim.spawnProp(8); });
  btnRebuild?.addEventListener('click', () => { audio.unlock(); sim.rebuildTowers(); });
  btnReset?.addEventListener('click', () => {
    audio.unlock();
    sim.reset(DEFAULT_SEED);
    renderer.resetCalibration();
    cam.reset();
    state.bulletTimeOn = false;
    state.rewinding = false;
    state.timeScale = 1.0;
    state.chargingThrow = false;
    state.throwCharge = 0;
    state.seenPackedAgentMask = false;
    state.prevAgentStates.clear();
    refreshBranches();
    syncControls();
  });

  // Grab / Charge / Throw helpers
  const beginGrabOrCharge = () => {
    audio.unlock();
    const holding = (sim.player[12] || 0) > 0.5;
    if (holding) {
      state.chargingThrow = true;
      state.throwCharge = 0.15;
      sim.setThrowCharge(state.throwCharge);
    } else {
      const [ax, ay, az] = state.lastAimPoint;
      sim.grabOrThrow(ax, ay, az, 0);
    }
  };

  const releaseGrabOrThrow = () => {
    if (!state.chargingThrow) return;
    const ch = state.throwCharge;
    state.chargingThrow = false;
    state.throwCharge = 0;
    const [ax, ay, az] = state.lastAimPoint;
    sim.grabOrThrow(ax, ay, az, ch);
    sim.setThrowCharge(0);
    cam.addShake(0.22 + ch * 0.36);
  };

  // Pointer lock mouse-look + drag-orbit fallback + Punch (LMB) / Kick (RMB)
  const pointers = new Map();
  let lastPinchDist = 0;

  const syncLockHint = () => {
    state.pointerLocked = document.pointerLockElement === canvas;
    if (lockHint) lockHint.classList.toggle('hidden', state.pointerLocked);
  };
  document.addEventListener('pointerlockchange', syncLockHint);
  syncLockHint();

  document.addEventListener('mousemove', (e) => {
    if (document.pointerLockElement === canvas) {
      cam.onDrag(e.movementX || 0, e.movementY || 0);
    }
  });

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    audio.unlock();
    if (e.button === 2) {
      doKick();
      return;
    }
    if (document.pointerLockElement === canvas && e.button === 0) {
      doPunch();
      return;
    }
    canvas.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, moved: 0, button: e.button });
  });
  canvas.addEventListener('pointermove', (e) => {
    if (document.pointerLockElement === canvas) return;
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    prev.x = e.clientX;
    prev.y = e.clientY;
    prev.moved += Math.hypot(dx, dy);
    if (pointers.size === 1) {
      cam.onDrag(dx, dy);
    } else if (pointers.size === 2) {
      const [a, b] = Array.from(pointers.values());
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (lastPinchDist > 0) cam.onWheel((lastPinchDist - d) * 2.5);
      lastPinchDist = d;
    }
  });
  const endPointer = (e) => {
    if (e.button === 2) return;
    const prev = pointers.get(e.pointerId);
    if (prev && prev.button === 0 && prev.moved < 8) {
      if (document.pointerLockElement !== canvas && e.pointerType === 'mouse') {
        try {
          const req = canvas.requestPointerLock?.();
          if (req && typeof req.catch === 'function') req.catch(() => {});
        } catch {}
      }
      doPunch();
    }
    pointers.delete(e.pointerId);
    if (pointers.size < 2) lastPinchDist = 0;
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    cam.onWheel(e.deltaY);
  }, { passive: false });

  // Jump hold helpers (defensive fallback to pulse jump if old WASM is loaded)
  const beginJumpHold = () => {
    audio.unlock();
    state.jumpHeld = true;
    if (typeof sim.e.mtx_set_jump_hold === 'function') {
      sim.setJumpHold(true);
    } else {
      jumpQueued = true;
    }
  };
  const endJumpHold = () => {
    if (!state.jumpHeld) return;
    state.jumpHeld = false;
    sim.setJumpHold(false);
  };

  // Keyboard bindings
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
      return;
    }
    audio.unlock();
    const code = e.code;
    if (code === 'Space' && !e.repeat) {
      e.preventDefault();
      beginJumpHold();
    } else if (code === 'KeyJ' && !e.repeat) {
      doPunch();
    } else if (code === 'KeyK' && !e.repeat) {
      doKick();
    } else if (code === 'KeyQ' && !e.repeat) {
      setBulletTime(!state.bulletTimeOn);
    } else if (code === 'KeyE' && !e.repeat) {
      beginGrabOrCharge();
    } else if (code === 'KeyX' || code === 'Escape') {
      sim.dropHeld();
      state.chargingThrow = false;
      state.throwCharge = 0;
    } else if (code === 'KeyR' && !e.repeat) {
      setRewinding(true);
    } else if (code === 'KeyT' && !e.repeat) {
      doFork();
    } else if (code === 'KeyC' && !e.repeat) {
      doDash();
    } else if (code === 'KeyF' && !e.repeat) {
      doShockwave();
    } else if (code === 'KeyB' && !e.repeat) {
      sim.fireVolley();
      cam.addShake(0.30);
    } else if (code === 'KeyP' && !e.repeat) {
      state.paused = !state.paused;
      sim.setPaused(state.paused);
      syncControls();
    } else if (code === 'KeyM' && !e.repeat) {
      audio.setMuted(!audio.isMuted());
      syncAudioButton();
    } else if ((code === 'KeyG' || code === 'Backquote') && !e.repeat) {
      setDebugOpen(!state.debugOpen);
    } else if (code === 'Digit1') {
      sim.switchBranch(0); refreshBranches();
    } else if (code === 'Digit2') {
      sim.switchBranch(1); refreshBranches();
    } else if (code === 'Digit3') {
      sim.switchBranch(2); refreshBranches();
    } else if (code === 'Digit4') {
      sim.switchBranch(3); refreshBranches();
    }
    keys.add(code);
  });

  window.addEventListener('keyup', (e) => {
    const code = e.code;
    keys.delete(code);
    if (code === 'Space') {
      endJumpHold();
    } else if (code === 'KeyE') {
      releaseGrabOrThrow();
    } else if (code === 'KeyR') {
      setRewinding(false);
    }
  });

  window.addEventListener('blur', () => {
    keys.clear();
    endJumpHold();
    setRewinding(false);
    if (state.chargingThrow) {
      state.chargingThrow = false;
      state.throwCharge = 0;
      sim.setThrowCharge(0);
    }
  });

  // Mobile on-screen touch button bindings
  const bindHold = (id, onDown, onUp) => {
    const node = document.getElementById(id);
    if (!node) return;
    node.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); audio.unlock(); onDown(); });
    const stop = (e) => { e.stopPropagation(); onUp(); };
    node.addEventListener('pointerup', stop);
    node.addEventListener('pointercancel', stop);
    node.addEventListener('pointerleave', stop);
  };
  bindHold('touch-fwd', () => { touchInput.z = 1; }, () => { if (touchInput.z > 0) touchInput.z = 0; });
  bindHold('touch-back', () => { touchInput.z = -1; }, () => { if (touchInput.z < 0) touchInput.z = 0; });
  bindHold('touch-left', () => { touchInput.x = -1; }, () => { if (touchInput.x < 0) touchInput.x = 0; });
  bindHold('touch-right', () => { touchInput.x = 1; }, () => { if (touchInput.x > 0) touchInput.x = 0; });
  bindHold('touch-punch', doPunch, () => {});
  bindHold('touch-kick', doKick, () => {});
  bindHold('touch-jump', beginJumpHold, endJumpHold);
  bindHold('touch-grab', beginGrabOrCharge, releaseGrabOrThrow);
  bindHold('touch-dash', doDash, () => {});
  bindHold('touch-wave', doShockwave, () => {});
  bindHold('touch-slow', () => setBulletTime(!state.bulletTimeOn), () => {});
  bindHold('touch-rew', () => setRewinding(true), () => setRewinding(false));
  bindHold('touch-fork', doFork, () => {});

  window.addEventListener('resize', () => renderer.resize());
  syncControls();
  refreshBranches();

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

    // Collect movement input and transform into camera-relative world horizontal basis
    let inRight = touchInput.x;
    let inFwd = touchInput.z;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) inRight -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) inRight += 1;
    if (keys.has('KeyW') || keys.has('ArrowUp')) inFwd += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) inFwd -= 1;

    const fwdX = -Math.sin(cam.yaw);
    const fwdZ = -Math.cos(cam.yaw);
    const rightX = Math.cos(cam.yaw);
    const rightZ = -Math.sin(cam.yaw);
    let worldMoveX = rightX * inRight + fwdX * inFwd;
    let worldMoveZ = rightZ * inRight + fwdZ * inFwd;
    const mLen = Math.hypot(worldMoveX, worldMoveZ);
    if (mLen > 1) {
      worldMoveX /= mLen;
      worldMoveZ /= mLen;
    }
    if (mLen > 0.05) {
      state.lastMoveX = worldMoveX;
      state.lastMoveZ = worldMoveZ;
    } else {
      state.lastMoveX = 0;
      state.lastMoveZ = 0;
    }
    const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight') || touchInput.sprint;

    sim.setInput(worldMoveX, worldMoveZ, cam.yaw, cam.pitch, sprint, jumpQueued);
    jumpQueued = false;

    if (state.chargingThrow) {
      state.throwCharge = clamp(state.throwCharge + dt * 1.15, 0, 1);
      sim.setThrowCharge(state.throwCharge);
    }

    // Step pure-Blood ECS simulation
    const t0 = performance.now();
    if (!state.paused && !state.scrubbing) {
      sim.step(dt);
    }
    sim.pullFrame();
    const ecsMs = performance.now() - t0;
    ecsMsSmooth = ecsMsSmooth === 0 ? ecsMs : ecsMsSmooth * 0.9 + ecsMs * 0.1;

    const tel = sim.telemetry;
    const simTime = tel[1] || 0;
    const liveScale = tel[2] ?? state.timeScale;
    const rewLive = (tel[3] || 0) > 0.5 || state.rewinding;
    const btAmt = clamp((0.65 - liveScale) / 0.58, 0, 1);

    // Decay dash visual burst impulse
    if (state.dashVisual > 0) {
      state.dashVisual = Math.max(0, state.dashVisual - dt * 2.8);
    }

    // Heavy landing camera shake + subtle marble ripple ring
    const curGrounded = (sim.player[9] || 0) > 0.5;
    const curVy = sim.player[4] || 0;
    if (curGrounded && !state.prevGrounded && state.prevVy < -6.2) {
      const impact = clamp((-state.prevVy - 5.5) / 8.0, 0.2, 1.0);
      cam.addShake(impact * 0.42);
      renderer.triggerShockwave(sim.player[0] || 0, sim.player[2] || 0, 3.2 + impact * 2.4, 0.46, 0);
    }
    state.prevGrounded = curGrounded;
    state.prevVy = curVy;

    // Wall-jump transition audio & VFX hook + Ragdoll / Ladder state
    const hasActionApi = typeof sim.e.mtx_read_player_action === 'function';
    const jumpCharge = hasActionApi ? clamp(sim.playerAction[0] || 0, 0, 1) : 0;
    const acroKind = hasActionApi ? Math.round(sim.playerAction[1] || 0) : 0;
    const acroProg = hasActionApi ? clamp(sim.playerAction[2] || 0, 0, 1) : 0;
    const ragdollT = hasActionApi && sim.playerAction.length >= 9 ? Math.max(0, sim.playerAction[8] || 0) : 0;
    const ragPitch = hasActionApi && sim.playerAction.length >= 10 ? (sim.playerAction[9] || 0) : 0;
    const ragRoll = hasActionApi && sim.playerAction.length >= 11 ? (sim.playerAction[10] || 0) : 0;
    const onLadder = hasActionApi && sim.playerAction.length >= 12 ? (sim.playerAction[11] || 0) > 0.5 : false;
    const isRagdolled = ragdollT > 0.05 || acroKind === ACRO_RAGDOLL;
    if (isRagdolled && !state.prevRagdoll) {
      cam.addShake(0.88);
      audio.playRagdollHit(0.96);
      renderer.triggerShockwave(sim.player[0] || 0, sim.player[2] || 0, 5.2, 0.52, 0);
    }
    state.prevRagdoll = isRagdolled;
    if (acroKind === ACRO_WALL_FLIP && state.prevAcroKind !== ACRO_WALL_FLIP) {
      audio.playWallJump();
      cam.addShake(0.28);
      renderer.triggerShockwave(sim.player[0] || 0, sim.player[2] || 0, 3.6, 0.40, 1);
    }
    state.prevAcroKind = acroKind;

    // Camera follows Neo smoothly with sprint FOV boost & Bullet-Time zoom
    const sprintAmt = sprint && mLen > 0.05 ? 1.0 : 0.0;
    cam.update(dt, sim.player, btAmt, sprintAmt);
    const aspect = (canvas.clientWidth || window.innerWidth) / Math.max(1, canvas.clientHeight || window.innerHeight);
    const { viewProj, invViewProj } = cam.matrices(aspect);

    // Local forward & right velocities relative to Neo's facing yaw
    const pYaw = sim.player[6] ?? Math.PI;
    const pVx = sim.player[3] || 0;
    const pVz = sim.player[5] || 0;
    const pFwdX = Math.sin(pYaw);
    const pFwdZ = Math.cos(pYaw);
    const pRightX = -Math.cos(pYaw);
    const pRightZ = Math.sin(pYaw);
    const fwdVel = pVx * pFwdX + pVz * pFwdZ;
    const rightVel = pVx * pRightX + pVz * pRightZ;

    // Evaluate GPU-skinned Neo & ALL parallel-timeline Ghost Neo skeletal poses (incl. during rewind & scrubbing)
    const holdVal = sim.player[12] || 0;
    const holdingKatana = holdVal > 1.5;
    let neoPose = null;
    if (neoAnimator) {
      const animDt = state.paused && !rewLive && !state.scrubbing ? 0 : dt;
      neoPose = neoAnimator.evaluatePose({
        speedNorm: sim.player[10] || 0,
        speed: Math.hypot(pVx, pVz),
        sprinting: sprint,
        grounded: curGrounded,
        jumpT: sim.player[11] || 0,
        holdFlag: holdVal > 0.5,
        holdingKatana,
        throwCharge: state.chargingThrow ? state.throwCharge : (sim.player[13] || 0),
        leanBack: sim.player[14] || 0,
        bulletTime: btAmt,
        rewinding: rewLive,
        dashAmt: state.dashVisual,
        animPhase: sim.player[8] || 0,
        camPitch: cam.pitch,
        fwdVel,
        rightVel,
        jumpCharge,
        acroKind,
        acroProg,
        ragPitch,
        ragRoll,
      }, animDt);

      const gCount = Math.min(sim.ghostPlayerCount, MAX_GHOST_NEOS, ghostAnimators.length);
      for (let g = 0; g < MAX_GHOST_NEOS; g++) {
        if (g < gCount) {
          const go = g * GHOST_PLAYER_STRIDE;
          if ((sim.ghostPlayers[go + 14] || 0) > 0.5 || rewLive || state.scrubbing) {
            const packed = sim.ghostPlayers[go + 15] || 0;
            const gKind = packed > 0.001 ? Math.floor(packed) : 0;
            const gProg = gKind >= 1 && gKind <= 12 ? clamp((packed - gKind) / 0.99, 0, 1) : 0;
            ghostPoses[g] = ghostAnimators[g].evaluatePose({
              speedNorm: sim.ghostPlayers[go + 9] || 0,
              grounded: (sim.ghostPlayers[go + 8] || 0) > 0.5,
              holdFlag: (sim.ghostPlayers[go + 10] || 0) > 0.5,
              leanBack: sim.ghostPlayers[go + 11] || 0,
              bulletTime: btAmt,
              rewinding: rewLive,
              animPhase: sim.ghostPlayers[go + 7] || 0,
              useExplicitPhase: true,
              acroKind: gKind >= 1 && gKind <= 12 ? gKind : 0,
              acroProg: gProg,
            }, animDt);
          } else {
            ghostPoses[g] = null;
          }
        } else {
          ghostPoses[g] = null;
        }
      }
    }

    let aliveAgents = 0;
    let deadAgents = 0;
    const totalAgents = Math.min(sim.agentCount, MAX_AGENTS);
    const nextAgentStates = new Map();
    let severedThisFrame = false;
    let killedThisFrame = false;
    let fxX = 0;
    let fxZ = 0;

    for (let a = 0; a < totalAgents; a++) {
      const ao = a * AGENT_STRIDE;
      const rawAlert = Math.round(sim.agents[ao + 14] || 0);
      if (rawAlert >= 8) state.seenPackedAgentMask = true;
      const alertState = rawAlert % 8;
      const limbMask = state.seenPackedAgentMask ? Math.floor(rawAlert / 8) : LIMB_ALL;
      const isDead = alertState === ALERT_DEAD;
      const eid = Math.round(sim.agents[ao + 15] ?? a);
      if (isDead) deadAgents += 1;
      else aliveAgents += 1;

      const prev = state.prevAgentStates.get(eid);
      if (prev && !rewLive && !state.scrubbing && !state.paused) {
        if ((prev.limbMask & ~limbMask) !== 0) {
          severedThisFrame = true;
          fxX = sim.agents[ao] || 0;
          fxZ = sim.agents[ao + 2] || 0;
        }
        if (prev.alertState !== ALERT_DEAD && isDead) {
          killedThisFrame = true;
          fxX = sim.agents[ao] || 0;
          fxZ = sim.agents[ao + 2] || 0;
        }
      }
      nextAgentStates.set(eid, { alertState, limbMask });

      if (neoAnimator && a < agentAnimators.length) {
        const aVx = sim.agents[ao + 3] || 0;
        const aVz = sim.agents[ao + 5] || 0;
        const aSpd = Math.hypot(aVx, aVz);
        const aAcroKind = Math.round(sim.agents[ao + 10] || 0);
        const aAcroProg = clamp(sim.agents[ao + 11] || 0, 0, 1);
        const aRagPitch = sim.agents[ao + 12] || 0;
        const aRagRoll = sim.agents[ao + 13] || 0;
        const animDt = state.paused && !rewLive && !state.scrubbing ? 0 : dt;
        agentPoses[a] = agentAnimators[a].evaluatePose({
          speedNorm: sim.agents[ao + 9] || 0,
          speed: aSpd,
          sprinting: aSpd > 4.2,
          grounded: (sim.agents[ao + 8] || 0) > 0.5,
          animPhase: sim.agents[ao + 7] || 0,
          useExplicitPhase: true,
          bulletTime: btAmt,
          rewinding: rewLive,
          acroKind: aAcroKind >= 0 && aAcroKind <= 12 ? aAcroKind : 0,
          acroProg: aAcroProg,
          ragPitch: aRagPitch,
          ragRoll: aRagRoll,
          limbMask,
          dead: isDead,
        }, animDt);
      }
    }
    for (let a = totalAgents; a < MAX_AGENTS; a++) {
      agentPoses[a] = null;
    }
    state.prevAgentStates = nextAgentStates;

    if (severedThisFrame || killedThisFrame) {
      audio.playDismember(killedThisFrame ? 1.0 : 0.88);
      cam.addShake(killedThisFrame ? 0.62 : 0.44);
      renderer.triggerShockwave(fxX, fxZ, killedThisFrame ? 5.6 : 4.0, 0.46, 0);
    }

    // Aim raycast from center crosshair
    const aim = raycastFromCamera(cam, sim);
    state.lastAimPoint = aim.aimPoint;
    if (aim.entityId !== state.lastAimEntityId && state.selectedBodyIdx < 0) {
      state.lastAimEntityId = aim.entityId;
      sim.setHighlight(aim.entityId);
    }

    // Audio
    audio.updateContinuous(tel, state.paused);
    const cues = sim.readAudioCues();
    if (cues.length > 0) audio.playCues(cues, state.paused);

    // Render WebGPU frame
    renderer.render({
      viewProj,
      invViewProj,
      camPos: cam.pos,
      wallTime: now * 0.001,
      simTime,
      timeScale: liveScale,
      rewinding: rewLive,
      neoBoost: (tel[18] || 0) > 0.5 || state.neoBoost,
      bodies: sim.bodies,
      bodyCount: sim.bodyCount,
      player: sim.player,
      ghostPlayers: sim.ghostPlayers,
      ghostPlayerCount: sim.ghostPlayerCount,
      ghostBodies: sim.ghostBodies,
      ghostBodyCount: sim.ghostBodyCount,
      trails: sim.trails,
      trailCount: sim.trailCount,
      neoPose,
      ghostPoses,
      playerAction: sim.playerAction,
      dashAmt: state.dashVisual,
      agents: sim.agents,
      agentCount: sim.agentCount,
      agentPoses,
      holdingKatana,
    });

    // Subtle visual CSS tint state hooks
    document.body.classList.toggle('is-bullet-time', btAmt > 0.25 && !rewLive);
    document.body.classList.toggle('is-rewinding', rewLive);
    document.body.classList.toggle('is-ragdoll', isRagdolled);

    // Ragdoll & Ladder HUD banners
    if (ragdollBanner) {
      if (ragdollT > 0.05) {
        ragdollBanner.textContent = `RAGDOLL — RECOVERING (${ragdollT.toFixed(1)}s)`;
        ragdollBanner.classList.remove('hidden', 'is-recovering');
      } else if (acroKind === ACRO_GETUP) {
        ragdollBanner.textContent = 'RECOVERING...';
        ragdollBanner.classList.remove('hidden');
        ragdollBanner.classList.add('is-recovering');
      } else {
        ragdollBanner.classList.add('hidden');
        ragdollBanner.classList.remove('is-recovering');
      }
    }
    if (ladderPrompt) {
      const climbing = (onLadder || acroKind === ACRO_CLIMB) && !isRagdolled && acroKind !== ACRO_GETUP;
      ladderPrompt.classList.toggle('hidden', !climbing);
    }

    // Center reticle prompt & throw/jump charge arc
    const holding = (sim.player[12] || 0) > 0.5;
    const isJumpCharging = !holding && jumpCharge > 0.02;
    if (retEl) {
      retEl.classList.toggle('is-aimed', aim.entityId >= 0 && !holding && !isJumpCharging);
      retEl.classList.toggle('is-holding', holding);
      retEl.classList.toggle('is-jump-charging', isJumpCharging);
    }
    if (retChargeArc) {
      const ch = holding
        ? (state.chargingThrow ? state.throwCharge : (sim.player[13] || 0))
        : (isJumpCharging ? jumpCharge : 0);
      const circ = 138.2;
      retChargeArc.style.strokeDashoffset = (circ * (1 - clamp(ch, 0, 1))).toFixed(1);
    }
    if (retPrompt) {
      if (holdingKatana) {
        retPrompt.textContent = state.chargingThrow
          ? `Charge ${Math.round(state.throwCharge * 100)}% · Release to Throw Katana`
          : 'KATANA • LMB Slash • Hold E Throw • X Drop';
      } else if (holding) {
        retPrompt.textContent = state.chargingThrow
          ? `Charge ${Math.round(state.throwCharge * 100)}% · Release to Throw`
          : 'LMB / J Throw · Hold [E] Charge · [X] Drop';
      } else if (isJumpCharging) {
        retPrompt.textContent = `JUMP ${Math.round(jumpCharge * 100)}%`;
      } else if (aim.entityId >= 0) {
        const rn = BODY_ROLES[aim.role] || 'PROP';
        retPrompt.textContent = aim.role === 8
          ? 'Grab KATANA [E] · Slash [LMB/J]'
          : `Grab ${rn} [E] · Punch [LMB/J]`;
      } else {
        retPrompt.textContent = '';
      }
    }

    // Timeline scrubber & synchronized multi-fork cursor dots
    const histLen = Math.max(0, Math.round(tel[7] || 0));
    const histCur = Math.round(tel[8] || 0);
    const activeBrNow = Math.round(tel[5] || 0);
    if (tlStrip) tlStrip.classList.toggle('is-rewinding', rewLive || state.scrubbing);
    if (tlScrub) {
      const maxVal = Math.max(0, histLen - 1);
      if (Number(tlScrub.max) !== maxVal) tlScrub.max = String(maxVal);
      if (!state.scrubbing) tlScrub.value = String(clamp(histCur, 0, maxVal));
    }
    updateBranchMarkers(Math.max(1, histLen), histCur, activeBrNow);
    if (tlTimeReadout) {
      const curSec = histLen > 1 ? (simTime * (histCur / Math.max(1, histLen - 1))) : simTime;
      tlTimeReadout.textContent = `${curSec.toFixed(1)}s / ${simTime.toFixed(1)}s`;
    }

    // Periodically sync branch metadata
    if (now - state.lastBranchesPoll > 420) {
      state.lastBranchesPoll = now;
      refreshBranches();
    }

    // Debug panel updates
    if (debugPanel && state.debugOpen) {
      if (now - state.lastStatusPoll > 280) {
        state.lastStatusPoll = now;
        cachedStatus = sim.scriptReadStatus();
        if (cachedStatus) debugPanel.updateScriptStatus(cachedStatus);
      }
      debugPanel.update({
        telemetry: tel,
        bodies: sim.bodies,
        bodyCount: sim.bodyCount,
        player: sim.player,
        ghostPlayers: sim.ghostPlayers,
        ghostPlayerCount: sim.ghostPlayerCount,
        trails: sim.trails,
        trailCount: sim.trailCount,
        ecsMs: ecsMsSmooth,
        recentCues: audio.getRecentCues(),
      });
    }

    // Top-right stats strip
    fpsFrames += 1;
    fpsClock += dt;
    if (fpsClock >= 0.35) {
      const fps = Math.round(fpsFrames / fpsClock);
      const activeBr = Math.round(tel[5] || 0);
      const brInfo = BRANCH_COLORS[activeBr % BRANCH_COLORS.length] || BRANCH_COLORS[0];
      if (statFps) statFps.textContent = String(fps);
      if (statTime) {
        statTime.textContent = rewLive ? 'REW' : `${liveScale.toFixed(2)}x`;
        statTime.style.color = rewLive ? '#38e8ff' : (btAmt > 0.25 ? '#39ff88' : '#e8f5ee');
      }
      if (statBranch) {
        statBranch.textContent = `${brInfo.label}/${Math.max(1, Math.round(tel[6] || 1))}`;
        statBranch.style.color = brInfo.hex;
      }
      if (statProps) statProps.textContent = String(Math.round(tel[10] || sim.bodyCount));
      if (statAgents) statAgents.textContent = totalAgents > 0 ? `${aliveAgents}/${totalAgents}` : '0';
      if (statKills) statKills.textContent = String(deadAgents);
      if (statEnt) statEnt.textContent = String(Math.round(tel[20] || 0));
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
