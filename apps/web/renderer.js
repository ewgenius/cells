// Bloodstream ("Them") — WebGPU renderer, interactive HUD overlay, BioAudioEngine & WASM bridge
// Matches examples/bloodstream/sim.blood ABI_VERSION = 2 float strides byte-for-byte.

import { createWebGpuRenderer } from './renderer_webgpu.js';
import { BioAudioEngine } from './audio.js';
import { createWasmEcsBridge } from './ecs_explorer.js';
import {
  EcsDebugPanel,
  drawEcsDebugOverlays,
  findNearestEntity,
  DEFAULT_DEBUG_LAYERS,
} from './debug_panel.js';

const ABI_VERSION = 2;

const WORLD_W = 1280;
const WORLD_H = 800;
const LOBE_HW = 116;
const LOBE_HH = 116;
const LOBE_PITCH = 216;
const MAX_LOBES = 12;

// Exact float strides (ABI_VERSION = 2)
const STRIDE_LOBE = 18;
const STRIDE_VESSEL = 12;
const STRIDE_ORGAN = 12;
const STRIDE_CELL = 8;
const STRIDE_LINK = 6;
const TELEMETRY_FLOATS = 30;

// Organ kinds
const ORG_HEART = 1;
const ORG_LUNG = 2;
const ORG_EYE = 4;
const ORG_MOUTH = 5;
const ORG_WOUND = 11;

// Cell kinds
const CELL_ERY = 7;
const CELL_THR = 8;
const CELL_LEU = 9;
const CELL_BAC = 10;
const CELL_DROP = 12;
const CELL_GAS = 13;

// Link kinds
const LINK_FIBRIN = 1;
const LINK_PSEUDOPOD = 2;

// Tool IDs
const TOOL_INSPECT = 0;
const TOOL_SCALPEL = 1;
const TOOL_BACTERIA = 2;
const TOOL_BREATH = 3;
const TOOL_SURGE = 4;
const TOOL_GRAFT = 5;
const TOOL_SEVER = 6;
const TOOL_DEFIB = 7;
const TOOL_CAUTERIZE = 8;

// Tool return codes
const TOOL_RES_NONE = 0;
const TOOL_RES_OK = 1;
const TOOL_RES_BLOCKED = 2;

// Death cause labels (matches sim.blood 0..4)
const DEATH_CAUSES = [
  'Alive',
  'Exsanguination',
  'Hypoxia',
  'Septic Shock',
  'Hypothermia',
];

const MAX_LINK_LEN = 28;
const MAX_LINK_LEN_SQ = MAX_LINK_LEN * MAX_LINK_LEN;

const TWO_PI = Math.PI * 2;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0 || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
};

// Contextual 1-line tool hints + matching accent colors
const TOOL_HINTS = {
  [TOOL_INSPECT]: {
    text: 'Hover organs, cuts, veins, cells & cubes to inspect — drag to pan',
    accent: '#d8b8ff',
    border: 'rgba(216, 184, 255, 0.42)',
  },
  [TOOL_SCALPEL]: {
    text: 'Drag across tissue to slice bleeding cuts & sever veins',
    accent: '#ff5263',
    border: 'rgba(255, 96, 108, 0.42)',
  },
  [TOOL_BACTERIA]: {
    text: 'Inject into an open cut — bacteria march toward the nearest heart',
    accent: '#88ff3c',
    border: 'rgba(136, 255, 60, 0.42)',
  },
  [TOOL_BREATH]: {
    text: 'Tap a lung hole to seal/open airway, or tap an open cube to inhale',
    accent: '#59e3f5',
    border: 'rgba(89, 227, 245, 0.42)',
  },
  [TOOL_SURGE]: {
    text: 'Cardiac surge — pumps fresh RBCs, platelets & WBCs out of the nearest heart',
    accent: '#f5c852',
    border: 'rgba(245, 200, 82, 0.42)',
  },
  [TOOL_GRAFT]: {
    text: 'Tap a glowing socket to slurp-fuse a new unique creature cube',
    accent: '#38f29c',
    border: 'rgba(56, 242, 156, 0.44)',
  },
  [TOOL_SEVER]: {
    text: 'Tap a cube to amputate it (leaves bleeding vein stumps)',
    accent: '#ff426c',
    border: 'rgba(255, 88, 122, 0.44)',
  },
  [TOOL_DEFIB]: {
    text: 'Electric shock — revives dead cubes (≥18% blood), jolts hearts & zaps bacteria',
    accent: '#48e8ff',
    border: 'rgba(84, 232, 255, 0.48)',
  },
  [TOOL_CAUTERIZE]: {
    text: 'Thermal cauterizer — instantly seals open cuts & sterilizes bacteria (+heat)',
    accent: '#ff9636',
    border: 'rgba(255, 156, 62, 0.46)',
  },
};

function decodeLobeFlags(raw) {
  const flags = (raw || 0) >>> 0;
  return {
    flags,
    accessoryId: flags & 0xF,
    mouthStyle: (flags >> 4) & 0x7,
    contourSeed: (flags >> 7) & 0x3F,
  };
}

function spawnBounceScale(spawnAnim) {
  if (spawnAnim === undefined || spawnAnim >= 0.999) return 1.0;
  const t = clamp(spawnAnim, 0, 1);
  // Elastic damped-jelly overshoot (~1.16x peak around t~0.33, viscous settle to 1.0)
  const env = Math.exp(-5.0 * t);
  const tail = 1 - Math.pow(t, 4);
  return Math.max(0.12, 1 - 0.86 * env * Math.cos(t * 9.5) * tail);
}

function deathCauseLabel(code) {
  const c = Math.round(code || 0);
  return DEATH_CAUSES[c] || 'Unknown';
}

// Deterministic PRNG for organic tendrils, spores, pores, and vessel bends
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashPair(x0, y0, x1, y1) {
  let h = (Math.imul(Math.round(x0 * 10), 73856093) ^
    Math.imul(Math.round(y0 * 10), 19349663) ^
    Math.imul(Math.round(x1 * 10), 83492791) ^
    Math.imul(Math.round(y1 * 10), 2971215073)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507) >>> 0;
  return (h >>> 0) / 4294967296;
}

function quadPointAndTangent(x0, y0, cx, cy, x1, y1, t) {
  const mt = 1 - t;
  const x = mt * mt * x0 + 2 * mt * t * cx + t * t * x1;
  const y = mt * mt * y0 + 2 * mt * t * cy + t * t * y1;
  const tx = 2 * mt * (cx - x0) + 2 * t * (x1 - cx);
  const ty = 2 * mt * (cy - y0) + 2 * t * (y1 - cy);
  const len = Math.hypot(tx, ty) || 1;
  return { x, y, tx: tx / len, ty: ty / len };
}

// Reusable WASM scratch buffer that grows cleanly on demand and never caches detached views
class WasmBuffer {
  constructor(exports, byteAlign = 16) {
    this.exports = exports;
    this.align = byteAlign;
    this.ptr = 0;
    this.bytes = 0;
  }

  ensureBytes(needed) {
    const req = Math.max(needed, 16) >>> 0;
    if (req <= this.bytes && this.ptr !== 0) return this.ptr;
    const next = Math.max(req, this.bytes ? this.bytes * 2 : 256) >>> 0;
    if (this.ptr !== 0) {
      this.exports.blood_free(this.ptr, this.bytes);
    }
    const p = this.exports.blood_alloc(next, this.align) >>> 0;
    if (!p) throw new Error(`blood_alloc(${next}) returned 0`);
    this.ptr = p;
    this.bytes = next;
    return p;
  }

  u8View(count) {
    const ptr = this.ensureBytes(count);
    return new Uint8Array(this.exports.memory.buffer, ptr, count);
  }

  u32View(count) {
    const ptr = this.ensureBytes(count * 4);
    return new Uint32Array(this.exports.memory.buffer, ptr, count);
  }

  f32View(count) {
    const ptr = this.ensureBytes(count * 4);
    return new Float32Array(this.exports.memory.buffer, ptr, count);
  }

  free() {
    if (this.ptr !== 0) {
      this.exports.blood_free(this.ptr, this.bytes);
      this.ptr = 0;
      this.bytes = 0;
    }
  }
}

class BloodstreamWasm {
  constructor(exports) {
    this.e = exports;
    this.handle = 0n;
    this.countsBuf = new WasmBuffer(exports);
    this.lobesBuf = new WasmBuffer(exports);
    this.vesselsBuf = new WasmBuffer(exports);
    this.organsBuf = new WasmBuffer(exports);
    this.cellsBuf = new WasmBuffer(exports);
    this.linksBuf = new WasmBuffer(exports);
    this.telBuf = new WasmBuffer(exports);
    this.scriptBuf = new WasmBuffer(exports);
    this.audioCueBuf = new WasmBuffer(exports);
    this._utf8Encoder = new TextEncoder();
    this._utf8Decoder = new TextDecoder();
    this.counts = new Uint32Array(6);

    // JS-side copied snapshots so view lifetime is trivially safe
    this.lobes = new Float32Array(0);
    this.vessels = new Float32Array(0);
    this.organs = new Float32Array(0);
    this.cells = new Float32Array(0);
    this.links = new Float32Array(0);
    this.telemetry = new Float32Array(TELEMETRY_FLOATS);
    this.nLobes = 0;
    this.nVessels = 0;
    this.nOrgans = 0;
    this.nCells = 0;
    this.nLinks = 0;
  }

  static async load(url = '/bloodstream.wasm') {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} loading ${url}`);
    }
    let instance;
    if (typeof WebAssembly.instantiateStreaming === 'function') {
      try {
        const out = await WebAssembly.instantiateStreaming(res.clone(), {});
        instance = out.instance;
      } catch {
        const bytes = await res.arrayBuffer();
        const out = await WebAssembly.instantiate(bytes, {});
        instance = out.instance;
      }
    } else {
      const bytes = await res.arrayBuffer();
      const out = await WebAssembly.instantiate(bytes, {});
      instance = out.instance;
    }
    const e = instance.exports;
    if (typeof e.__wasm_call_ctors === 'function') {
      e.__wasm_call_ctors();
    }
    return new BloodstreamWasm(e);
  }

  open(seed, creatureCount) {
    this.handle = BigInt(this.e.bloodstream_open(BigInt(seed), creatureCount >>> 0));
    if (this.handle === 0n) {
      throw new Error('bloodstream_open returned null handle');
    }
  }

  reset(creatureCount) {
    this.e.bloodstream_reset(this.handle, creatureCount >>> 0);
  }

  step(steps) {
    return this.e.bloodstream_step(this.handle, steps >>> 0) >>> 0;
  }

  setCursor(wx, wy) {
    this.e.bloodstream_set_cursor(this.handle, wx, wy);
  }

  applyTool(tool, wx, wy) {
    return this.e.bloodstream_apply_tool(this.handle, tool >>> 0, wx, wy) >>> 0;
  }

  applyCutSegment(x0, y0, x1, y1) {
    if (typeof this.e.bloodstream_apply_cut_segment === 'function') {
      return this.e.bloodstream_apply_cut_segment(this.handle, x0, y0, x1, y1) >>> 0;
    }
    return this.e.bloodstream_apply_tool(this.handle, TOOL_SCALPEL, x1, y1) >>> 0;
  }

  addCube(wx = -1, wy = -1) {
    if (typeof this.e.bloodstream_add_cube === 'function') {
      return this.e.bloodstream_add_cube(this.handle, wx, wy) >>> 0;
    }
    return TOOL_RES_NONE;
  }

  removeCube(wx = -1, wy = -1) {
    if (typeof this.e.bloodstream_remove_cube === 'function') {
      return this.e.bloodstream_remove_cube(this.handle, wx, wy) >>> 0;
    }
    return TOOL_RES_NONE;
  }

  rewindOne() {
    return this.e.bloodstream_rewind_one(this.handle) >>> 0;
  }

  rewindTo(idx) {
    return this.e.bloodstream_rewind_to(this.handle, idx >>> 0) >>> 0;
  }

  _readFloatStream(buf, reader, cap, destProp) {
    const count = Math.max(cap | 0, 0);
    if (count === 0) return 0;
    const ptr = buf.ensureBytes(count * 4);
    const read = reader.call(this.e, this.handle, ptr, count >>> 0) >>> 0;
    const view = new Float32Array(this.e.memory.buffer, ptr, read);
    let dst = this[destProp];
    if (dst.length < read) {
      dst = new Float32Array(Math.max(read, dst.length ? dst.length * 2 : 64));
      this[destProp] = dst;
    }
    dst.set(view);
    return read;
  }

  pullFrame() {
    const cPtr = this.countsBuf.ensureBytes(24);
    this.e.bloodstream_frame_counts(this.handle, cPtr, 6);
    const cView = new Uint32Array(this.e.memory.buffer, cPtr, 6);
    for (let i = 0; i < 6; i++) this.counts[i] = cView[i] >>> 0;

    const rLobes = this._readFloatStream(this.lobesBuf, this.e.bloodstream_read_lobes, this.counts[0], 'lobes');
    const rVessels = this._readFloatStream(this.vesselsBuf, this.e.bloodstream_read_vessels, this.counts[1], 'vessels');
    const rOrgans = this._readFloatStream(this.organsBuf, this.e.bloodstream_read_organs, this.counts[2], 'organs');
    const rCells = this._readFloatStream(this.cellsBuf, this.e.bloodstream_read_cells, this.counts[3], 'cells');
    const rLinks = this._readFloatStream(this.linksBuf, this.e.bloodstream_read_links, this.counts[4], 'links');
    const rTel = this._readFloatStream(this.telBuf, this.e.bloodstream_read_telemetry, Math.max(this.counts[5], TELEMETRY_FLOATS), 'telemetry');

    this.nLobes = Math.floor(rLobes / STRIDE_LOBE);
    this.nVessels = Math.floor(rVessels / STRIDE_VESSEL);
    this.nOrgans = Math.floor(rOrgans / STRIDE_ORGAN);
    this.nCells = Math.floor(rCells / STRIDE_CELL);
    this.nLinks = Math.floor(rLinks / STRIDE_LINK);
    this.frameRev = (this.frameRev || 0) + 1;
    return rTel;
  }

  scriptCount() {
    if (typeof this.e.bloodstream_script_count !== 'function' || this.handle === 0n) {
      return 0;
    }
    return this.e.bloodstream_script_count(this.handle) >>> 0;
  }

  scriptSetEnabled(slotId, enabled) {
    if (typeof this.e.bloodstream_script_set_enabled !== 'function' || this.handle === 0n) {
      return 0;
    }
    return this.e.bloodstream_script_set_enabled(this.handle, slotId >>> 0, enabled ? 1 : 0) >>> 0;
  }

  scriptUpsert(slotId, enabled, sourceStr) {
    if (typeof this.e.bloodstream_script_upsert !== 'function' || this.handle === 0n) {
      return 0;
    }
    const bytes = this._utf8Encoder.encode(typeof sourceStr === 'string' ? sourceStr : String(sourceStr ?? ''));
    const view = this.scriptBuf.u8View(bytes.length);
    if (bytes.length > 0) view.set(bytes);
    return this.e.bloodstream_script_upsert(
      this.handle,
      slotId >>> 0,
      enabled ? 1 : 0,
      view.byteOffset,
      bytes.length >>> 0,
    ) >>> 0;
  }

  _readUtf8(fn, extraArgs) {
    const total = fn.call(this.e, this.handle, ...extraArgs, 0, 0) >>> 0;
    if (total === 0) return null;
    let ptr = this.scriptBuf.ensureBytes(total);
    let read = fn.call(this.e, this.handle, ...extraArgs, ptr, total) >>> 0;
    if (read > total) {
      ptr = this.scriptBuf.ensureBytes(read);
      read = fn.call(this.e, this.handle, ...extraArgs, ptr, read) >>> 0;
    }
    if (read === 0) return '';
    return this._utf8Decoder.decode(new Uint8Array(this.e.memory.buffer, ptr, Math.min(read, this.scriptBuf.bytes)));
  }

  scriptReadSource(slotId) {
    if (typeof this.e.bloodstream_script_read_source !== 'function' || this.handle === 0n) {
      return '';
    }
    try {
      return this._readUtf8(this.e.bloodstream_script_read_source, [slotId >>> 0]) ?? '';
    } catch {
      return '';
    }
  }

  scriptReadStatus() {
    if (typeof this.e.bloodstream_script_read_status !== 'function' || this.handle === 0n) {
      return null;
    }
    try {
      const raw = this._readUtf8(this.e.bloodstream_script_read_status, []);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      return {
        slots: Array.isArray(parsed.slots) ? parsed.slots : [],
        steps: Number.isFinite(parsed.steps) ? parsed.steps : 0,
        activeFibers: Number.isFinite(parsed.activeFibers) ? parsed.activeFibers : 0,
        logs: Array.isArray(parsed.logs) ? parsed.logs : [],
      };
    } catch {
      return null;
    }
  }

  drainAudioCues() {
    if (typeof this.e.bloodstream_drain_audio_cues !== 'function' || this.handle === 0n) {
      return [];
    }
    const need = this.e.bloodstream_drain_audio_cues(this.handle, 0, 0) >>> 0;
    if (need === 0) return [];
    const view = this.audioCueBuf.f32View(need);
    const read = this.e.bloodstream_drain_audio_cues(this.handle, this.audioCueBuf.ptr, need) >>> 0;
    if (read === 0) return [];
    return Array.from(view.subarray(0, Math.min(read, need)));
  }

  close() {
    if (this.handle !== 0n) {
      this.e.bloodstream_close(this.handle);
      this.handle = 0n;
    }
    this.countsBuf.free();
    this.lobesBuf.free();
    this.vesselsBuf.free();
    this.organsBuf.free();
    this.cellsBuf.free();
    this.linksBuf.free();
    this.telBuf.free();
    this.scriptBuf.free();
    this.audioCueBuf.free();
  }
}

// =============================================================================
// Pressure-driven arterial spray arcs/droplets from severed vessel open ends
// =============================================================================
class SpraySystem {
  constructor() {
    this.rng = mulberry32(0x9a11b3);
    this.particles = [];
    this.accum = 0;
  }

  emitFromSevered(dt, vessels, nVessels, lobes, nLobes, time) {
    if (nVessels <= 0 || nLobes <= 0) return;
    this.accum += dt;
    const step = 1 / 42;
    const doEmit = this.accum >= step;
    if (doEmit) {
      this.accum = Math.min(this.accum - step, step);
      for (let i = 0; i < nVessels; i++) {
        if (this.particles.length >= 140) break;
        const o = i * STRIDE_VESSEL;
        const sevVal = vessels[o + 11];
        if (sevVal <= 0.5 || sevVal >= 1.5) continue; // intact or quarantined clot dam

        const x0 = vessels[o], y0 = vessels[o + 1];
        const x1 = vessels[o + 2], y1 = vessels[o + 3];
        const dx = x1 - x0, dy = y1 - y0;
        const len = Math.hypot(dx, dy);
        if (len < 2) continue;
        const nx = -dy / len, ny = dx / len;
        const h = hashPair(x0, y0, x1, y1);
        const bend = (h - 0.5) * Math.min(len * 0.22, 20) + Math.sin(time * 2.1 + h * TWO_PI) * 1.3;
        const cpx = (x0 + x1) * 0.5 + nx * bend;
        const cpy = (y0 + y1) * 0.5 + ny * bend;

        const mx = (x0 + x1) * 0.5;
        const my = (y0 + y1) * 0.5;
        const lobeIdx = findNearestLobe(lobes, nLobes, mx, my);
        const lo = lobeIdx * STRIDE_LOBE;
        const pressure = lobeIdx >= 0 ? clamp(lobes[lo + 12] || 0, 0, 180) : 90;
        const isDead = lobeIdx >= 0 && Math.round(lobes[lo + 15] || 0) > 0;
        if (isDead && pressure < 12) continue;

        const systolic = 0.35 + 0.65 * Math.pow(Math.max(0, Math.sin(time * 7.2 + h * TWO_PI)), 2);
        const pNorm = clamp(pressure / 130, 0.08, 1.35);

        // High pressure (>80 mmHg): forceful arterial spurts; low (<35 mmHg): weak dark ooze
        const emitProb = pressure > 80
          ? 0.55 + 0.4 * systolic
          : pressure < 35
            ? 0.16 + 0.14 * systolic
            : 0.34 + 0.3 * systolic;
        if (this.rng() > emitProb) continue;

        // Emit from either open torn cuff (t=0.42 pointing +t, t=0.58 pointing -t)
        const side = this.rng() < 0.5 ? 0 : 1;
        const tEnd = side === 0 ? 0.42 : 0.58;
        const dirSign = side === 0 ? 1 : -1;
        const pt = quadPointAndTangent(x0, y0, cpx, cpy, x1, y1, tEnd);
        const spread = (this.rng() - 0.5) * (pressure > 80 ? 0.85 : 1.15);
        const cosS = Math.cos(spread), sinS = Math.sin(spread);
        const vxDir = (pt.tx * dirSign) * cosS - (pt.ty * dirSign) * sinS;
        const vyDir = (pt.tx * dirSign) * sinS + (pt.ty * dirSign) * cosS;

        const speed = pressure > 80
          ? (135 + this.rng() * 145) * (0.7 + 0.55 * systolic) * pNorm
          : pressure < 35
            ? 14 + this.rng() * 28
            : (55 + this.rng() * 78) * (0.65 + 0.45 * systolic);

        const darkOoze = pressure < 35;
        this.particles.push({
          x: pt.x,
          y: pt.y,
          vx: vxDir * speed,
          vy: vyDir * speed - (darkOoze ? 0 : 28 * pNorm),
          r: darkOoze ? 2.4 + this.rng() * 2.0 : 1.6 + this.rng() * 2.2,
          life: darkOoze ? 0.55 + this.rng() * 0.35 : 0.32 + this.rng() * 0.34,
          maxLife: darkOoze ? 0.9 : 0.66,
          dark: darkOoze,
        });
      }
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vy += (p.dark ? 160 : 320) * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }

  draw(ctx) {
    if (this.particles.length === 0) return;
    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const a = clamp(p.life / p.maxLife, 0, 1);
      const speed = Math.hypot(p.vx, p.vy);
      if (speed > 45 && !p.dark) {
        // High-pressure crimson arterial streak
        const tail = Math.min(speed * 0.045, 14);
        const nx = p.vx / speed;
        const ny = p.vy / speed;
        ctx.strokeStyle = `rgba(255, 42, 58, ${a * 0.85})`;
        ctx.lineWidth = p.r * 1.1;
        ctx.beginPath();
        ctx.moveTo(p.x - nx * tail, p.y - ny * tail);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }
      ctx.fillStyle = p.dark
        ? `rgba(112, 12, 26, ${a * 0.9})`
        : `rgba(255, 58, 70, ${a * 0.95})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, TWO_PI);
      ctx.fill();
      if (!p.dark && a > 0.35) {
        ctx.fillStyle = `rgba(255, 224, 218, ${a * 0.55})`;
        ctx.beginPath();
        ctx.arc(p.x - p.r * 0.25, p.y - p.r * 0.25, p.r * 0.35, 0, TWO_PI);
        ctx.fill();
      }
    }
    ctx.restore();
  }
}

// =============================================================================
// Sludgy / slurpy graft attachment VFX (tendrils, slime globs, popping bubbles)
// =============================================================================
class SludgeGraftSystem {
  constructor() {
    this.rng = mulberry32(0xc09e55);
    this.globs = [];
    this.bubbles = [];
    this.seenAnim = new Float32Array(MAX_LOBES);
    this.seenAnim.fill(1);
  }

  triggerBurst(cx, cy, nx = 0, ny = 0) {
    const baseAngle = nx || ny ? Math.atan2(ny, nx) : 0;
    const hasDir = Math.abs(nx) + Math.abs(ny) > 0.01;
    // Glossy crimson-pink slime globs bursting outward from seam
    const globCount = 12 + ((this.rng() * 6) | 0);
    for (let i = 0; i < globCount; i++) {
      if (this.globs.length >= 120) this.globs.shift();
      const ang = hasDir
        ? baseAngle + (this.rng() - 0.5) * 2.2
        : this.rng() * TWO_PI;
      const spd = 45 + this.rng() * 145;
      const maxLife = 0.45 + this.rng() * 0.48;
      this.globs.push({
        x: cx + Math.cos(ang) * (10 + this.rng() * 24),
        y: cy + Math.sin(ang) * (10 + this.rng() * 24),
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - (22 + this.rng() * 42),
        r: 3.2 + this.rng() * 6.0,
        life: maxLife,
        maxLife,
        pale: this.rng() < 0.38,
      });
    }
    // Popping wet slime bubbles around the fusion seam
    const bubbleCount = 8 + ((this.rng() * 5) | 0);
    for (let i = 0; i < bubbleCount; i++) {
      if (this.bubbles.length >= 64) this.bubbles.shift();
      const ang = this.rng() * TWO_PI;
      const dist = 24 + this.rng() * 68;
      const maxLife = 0.36 + this.rng() * 0.46;
      this.bubbles.push({
        x: cx + Math.cos(ang) * dist,
        y: cy + Math.sin(ang) * dist,
        vy: -14 - this.rng() * 32,
        r0: 2.5 + this.rng() * 4.5,
        r1: 8.5 + this.rng() * 11.5,
        life: maxLife,
        maxLife,
      });
    }
  }

  update(dt, lobes, nLobes) {
    // Auto-trigger wet splatter whenever a lobe starts animating fresh (< 0.99)
    for (let i = 0; i < nLobes && i < MAX_LOBES; i++) {
      const o = i * STRIDE_LOBE;
      const sa = lobes[o + 17] ?? 1;
      const prev = this.seenAnim[i];
      if (sa < 0.99 && (prev >= 0.99 || sa + 0.25 < prev)) {
        const cx = lobes[o];
        const cy = lobes[o + 1];
        let nx = 0;
        let ny = 0;
        let bestD = 1e9;
        for (let j = 0; j < nLobes; j++) {
          if (i === j) continue;
          const jo = j * STRIDE_LOBE;
          const dx = cx - lobes[jo];
          const dy = cy - lobes[jo + 1];
          const d = Math.hypot(dx, dy);
          if (d > 1 && d < bestD) {
            bestD = d;
            nx = dx / d;
            ny = dy / d;
          }
        }
        const sx = nx ? cx - nx * lobes[o + 2] * 0.72 : cx;
        const sy = ny ? cy - ny * lobes[o + 3] * 0.72 : cy;
        this.triggerBurst(sx, sy, nx, ny);
      }
      this.seenAnim[i] = sa;
    }
    for (let i = nLobes; i < MAX_LOBES; i++) this.seenAnim[i] = 1;

    for (let i = this.globs.length - 1; i >= 0; i--) {
      const g = this.globs[i];
      g.life -= dt;
      if (g.life <= 0) {
        this.globs.splice(i, 1);
        continue;
      }
      g.vy += 260 * dt;
      g.vx *= Math.max(0, 1 - dt * 1.4);
      g.x += g.vx * dt;
      g.y += g.vy * dt;
    }

    for (let i = this.bubbles.length - 1; i >= 0; i--) {
      const b = this.bubbles[i];
      b.life -= dt;
      if (b.life <= 0) {
        this.bubbles.splice(i, 1);
        continue;
      }
      b.y += b.vy * dt;
    }
  }

  _drawMucusTendrils(ctx, lobes, nLobes, time) {
    for (let i = 0; i < nLobes; i++) {
      const o = i * STRIDE_LOBE;
      const sa = lobes[o + 17] ?? 1;
      if (sa >= 0.99) continue;
      const t = clamp(sa, 0, 1);
      const cx = lobes[o];
      const cy = lobes[o + 1];
      const hw = lobes[o + 2];
      const hh = lobes[o + 3];

      // Find up to 2 closest neighboring lobes
      const neighbors = [];
      for (let j = 0; j < nLobes; j++) {
        if (i === j) continue;
        const jo = j * STRIDE_LOBE;
        const d = Math.hypot(lobes[jo] - cx, lobes[jo + 1] - cy);
        if (d > 10 && d < LOBE_PITCH * 1.55) {
          neighbors.push({ j, d });
        }
      }
      neighbors.sort((a, b) => a.d - b.d);
      const maxNbr = Math.min(2, neighbors.length);

      // Subtle glossy wet jelly ripple ringing the freshly fused lobe
      const rimAlpha = Math.sin(clamp(t, 0, 1) * Math.PI) * 0.55;
      if (rimAlpha > 0.02) {
        const sc = spawnBounceScale(t);
        const rx = hw * sc * 0.96;
        const ry = hh * sc * 0.96;
        ctx.save();
        ctx.strokeStyle = `rgba(255, 168, 188, ${rimAlpha.toFixed(3)})`;
        ctx.lineWidth = 2.6 + (1 - t) * 4.2;
        ctx.beginPath();
        ctx.roundRect(cx - rx, cy - ry, rx * 2, ry * 2, Math.min(rx, ry) * 0.44);
        ctx.stroke();
        ctx.restore();
      }

      for (let ni = 0; ni < maxNbr; ni++) {
        const jo = neighbors[ni].j * STRIDE_LOBE;
        const ncx = lobes[jo];
        const ncy = lobes[jo + 1];
        const dx = ncx - cx;
        const dy = ncy - cy;
        const dist = Math.hypot(dx, dy) || 1;
        const ux = dx / dist;
        const uy = dy / dist;
        const px = -uy;
        const py = ux;

        // Seam midpoint & endpoints anchored slightly inside each facing edge
        const sc = spawnBounceScale(t);
        const ax = cx + ux * (Math.abs(ux) > Math.abs(uy) ? hw : hh) * Math.min(sc, 0.98) * 0.72;
        const ay = cy + uy * (Math.abs(ux) > Math.abs(uy) ? hw : hh) * Math.min(sc, 0.98) * 0.72;
        const bx = ncx - ux * (Math.abs(ux) > Math.abs(uy) ? lobes[jo + 2] : lobes[jo + 3]) * 0.72;
        const by = ncy - uy * (Math.abs(ux) > Math.abs(uy) ? lobes[jo + 2] : lobes[jo + 3]) * 0.72;
        const mx = (ax + bx) * 0.5;
        const my = (ay + by) * 0.5;

        const span = Math.min(hw, hh) * 0.72;
        const strandCount = 6;
        const snapped = t > 0.72;
        const fade = snapped ? clamp(1 - (t - 0.72) / 0.27, 0, 1) : 1;

        for (let s = 0; s < strandCount; s++) {
          const frac = (s / (strandCount - 1)) * 2 - 1;
          const off = frac * span + Math.sin(time * 9 + s * 2.1 + i) * 3.5;
          const sway = Math.sin(time * 13 + s * 1.7 + ni * 2.4) * (1 - t * 0.6) * 8.5;
          const x0 = ax + px * off;
          const y0 = ay + py * off;
          const x1 = bx + px * (off * 0.92);
          const y1 = by + py * (off * 0.92);
          const thickness = (6.8 - Math.abs(frac) * 2.4) * Math.max(0.18, 1 - t * 0.82);

          if (!snapped) {
            const cpx = (x0 + x1) * 0.5 + px * sway;
            const cpy = (y0 + y1) * 0.5 + py * sway + 4 * (1 - t);
            ctx.lineCap = 'round';
            // Deep wet crimson outer mucus sheath
            ctx.strokeStyle = `rgba(148, 22, 48, ${(0.88 * fade).toFixed(3)})`;
            ctx.lineWidth = thickness + 2.4;
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.quadraticCurveTo(cpx, cpy, x1, y1);
            ctx.stroke();

            // Bright wet pink-crimson core strand
            ctx.strokeStyle = `rgba(255, 118, 148, ${(0.82 * fade).toFixed(3)})`;
            ctx.lineWidth = Math.max(1.2, thickness * 0.56);
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.quadraticCurveTo(cpx, cpy, x1, y1);
            ctx.stroke();

            // Specular slime glint line
            ctx.strokeStyle = `rgba(255, 232, 236, ${(0.62 * fade).toFixed(3)})`;
            ctx.lineWidth = Math.max(0.6, thickness * 0.22);
            ctx.beginPath();
            ctx.moveTo(x0 - px * 0.8, y0 - py * 0.8);
            ctx.quadraticCurveTo(cpx - px * 0.8, cpy - py * 0.8, x1 - px * 0.8, y1 - py * 0.8);
            ctx.stroke();
          } else {
            // Snapped past t = 0.72: two retracting stubs + glossy snapped droplets
            const retract = clamp((t - 0.72) / 0.27, 0, 1);
            const stubFrac = 0.34 * (1 - retract * 0.72);
            const sx0 = lerp(x0, x1, stubFrac);
            const sy0 = lerp(y0, y1, stubFrac);
            const sx1 = lerp(x1, x0, stubFrac);
            const sy1 = lerp(y1, y0, stubFrac);

            ctx.strokeStyle = `rgba(180, 32, 62, ${(0.82 * fade).toFixed(3)})`;
            ctx.lineWidth = Math.max(1.1, thickness * 1.15);
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(sx0, sy0);
            ctx.moveTo(x1, y1);
            ctx.lineTo(sx1, sy1);
            ctx.stroke();

            // Rounded snapped slime tips + falling mid-droplet
            ctx.fillStyle = `rgba(255, 134, 158, ${(0.88 * fade).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(sx0, sy0, 2.2 * fade + 0.8, 0, TWO_PI);
            ctx.arc(sx1, sy1, 2.2 * fade + 0.8, 0, TWO_PI);
            ctx.fill();

            const dropX = mx + px * off * 0.96;
            const dropY = my + py * off * 0.96 + retract * 18;
            ctx.fillStyle = `rgba(235, 62, 92, ${(0.9 * fade).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(dropX, dropY, 2.6 + (s % 2) * 1.1, 0, TWO_PI);
            ctx.fill();
            ctx.fillStyle = `rgba(255, 232, 236, ${(0.75 * fade).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(dropX - 0.8, dropY - 0.8, 0.9, 0, TWO_PI);
            ctx.fill();
          }
        }

        // 3 pulsing wet seam bubbles sitting along the fusion line
        for (let b = 0; b < 3; b++) {
          const bp = clamp((t * 1.45 - b * 0.16), 0, 1);
          if (bp <= 0.02 || bp >= 0.98) continue;
          const bOff = (b - 1) * span * 0.62;
          const bxPos = mx + px * bOff;
          const byPos = my + py * bOff;
          const br = lerp(2.5, 10.5, bp);
          const ba = (1 - bp) * 0.78;
          ctx.fillStyle = `rgba(255, 136, 162, ${(ba * 0.35).toFixed(3)})`;
          ctx.strokeStyle = `rgba(255, 206, 218, ${ba.toFixed(3)})`;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(bxPos, byPos, br, 0, TWO_PI);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = `rgba(255, 248, 250, ${(ba * 0.9).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(bxPos - br * 0.32, byPos - br * 0.32, Math.max(0.8, br * 0.22), 0, TWO_PI);
          ctx.fill();
        }
      }
    }
  }

  draw(ctx, lobes, nLobes, time) {
    ctx.save();
    this._drawMucusTendrils(ctx, lobes, nLobes, time);

    // Flying glossy slime globs
    for (let i = 0; i < this.globs.length; i++) {
      const g = this.globs[i];
      const a = clamp(g.life / g.maxLife, 0, 1);
      const r = g.r * (0.45 + 0.55 * a);
      const spd = Math.hypot(g.vx, g.vy);
      if (spd > 32) {
        const nx = g.vx / spd;
        const ny = g.vy / spd;
        ctx.strokeStyle = g.pale
          ? `rgba(255, 146, 174, ${(a * 0.52).toFixed(3)})`
          : `rgba(176, 24, 52, ${(a * 0.58).toFixed(3)})`;
        ctx.lineWidth = r * 1.15;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(g.x - nx * Math.min(spd * 0.06, 18), g.y - ny * Math.min(spd * 0.06, 18));
        ctx.lineTo(g.x, g.y);
        ctx.stroke();
      }
      ctx.fillStyle = g.pale
        ? `rgba(255, 148, 174, ${(a * 0.9).toFixed(3)})`
        : `rgba(218, 38, 68, ${(a * 0.92).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(g.x, g.y, r, 0, TWO_PI);
      ctx.fill();
      ctx.fillStyle = `rgba(255, 236, 240, ${(a * 0.72).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(g.x - r * 0.28, g.y - r * 0.28, Math.max(0.8, r * 0.3), 0, TWO_PI);
      ctx.fill();
    }

    // Popping translucent wet bubbles
    for (let i = 0; i < this.bubbles.length; i++) {
      const b = this.bubbles[i];
      const u = clamp(1 - b.life / b.maxLife, 0, 1);
      const r = lerp(b.r0, b.r1, u);
      const a = (1 - u) * 0.85;
      if (u < 0.78) {
        ctx.fillStyle = `rgba(255, 152, 176, ${(a * 0.22).toFixed(3)})`;
        ctx.strokeStyle = `rgba(255, 214, 224, ${a.toFixed(3)})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(b.x, b.y, r, 0, TWO_PI);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = `rgba(255, 250, 252, ${(a * 0.88).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(b.x - r * 0.3, b.y - r * 0.3, Math.max(0.8, r * 0.2), 0, TWO_PI);
        ctx.fill();
      } else {
        // Burst ring right as the bubble pops
        const burst = (u - 0.78) / 0.22;
        ctx.strokeStyle = `rgba(255, 198, 212, ${((1 - burst) * 0.85).toFixed(3)})`;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.arc(b.x, b.y, r * (1 + burst * 0.45), 0, TWO_PI);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    ctx.restore();
  }
}

// =============================================================================
// Interactive tool trail & shockwave FX
// =============================================================================
class FxSystem {
  constructor() {
    this.slashTrail = [];
    this.ripples = [];
    this.bolts = [];
    this.embers = [];
    this.rng = mulberry32(0x7d3f1a);
  }

  addSlash(x, y) {
    this.slashTrail.push({ x, y, life: 0.34, maxLife: 0.34 });
    if (this.slashTrail.length > 48) this.slashTrail.shift();
  }

  addRipple(x, y, color, maxR = 64, life = 0.52, width = 2.6) {
    this.ripples.push({ x, y, r: 6, maxR, color, life, maxLife: life, width });
  }

  addLightning(x, y) {
    // Bright electric cyan-white discharge flash ring
    this.addRipple(x, y, 'rgba(130, 246, 255, 0.96)', 76, 0.32, 3.6);
    this.addRipple(x, y, 'rgba(240, 254, 255, 0.98)', 38, 0.18, 2.6);

    const boltCount = 5 + ((this.rng() * 3) | 0);
    for (let i = 0; i < boltCount; i++) {
      const baseAngle = (i / boltCount) * TWO_PI + (this.rng() - 0.5) * 0.55;
      const len = 46 + this.rng() * 58;
      const segs = 5 + ((this.rng() * 3) | 0);
      const pts = [[x, y]];
      const branches = [];
      let px = x;
      let py = y;
      let ang = baseAngle;
      for (let s = 1; s <= segs; s++) {
        ang += (this.rng() - 0.5) * 0.95;
        const step = (len / segs) * (0.72 + this.rng() * 0.58);
        px += Math.cos(ang) * step;
        py += Math.sin(ang) * step;
        pts.push([px, py]);
        if (s >= 2 && s < segs && this.rng() < 0.48) {
          let bx = px;
          let by = py;
          let bang = ang + (this.rng() < 0.5 ? -1 : 1) * (0.52 + this.rng() * 0.55);
          const bPts = [[bx, by]];
          const bSegs = 2 + ((this.rng() * 2) | 0);
          for (let bs = 0; bs < bSegs; bs++) {
            bang += (this.rng() - 0.5) * 0.72;
            const bStep = 10 + this.rng() * 14;
            bx += Math.cos(bang) * bStep;
            by += Math.sin(bang) * bStep;
            bPts.push([bx, by]);
          }
          branches.push(bPts);
        }
      }
      const maxLife = 0.24 + this.rng() * 0.16;
      this.bolts.push({
        pts,
        branches,
        life: maxLife,
        maxLife,
        width: 1.6 + this.rng() * 1.4,
      });
    }
    if (this.bolts.length > 24) this.bolts.splice(0, this.bolts.length - 24);
  }

  addEmbers(x, y) {
    // Sizzling heat-wave ring
    this.addRipple(x, y, 'rgba(255, 146, 42, 0.88)', 44, 0.34, 2.5);
    this.addRipple(x, y, 'rgba(255, 224, 128, 0.9)', 20, 0.2, 1.8);

    const count = 12 + ((this.rng() * 6) | 0);
    for (let i = 0; i < count; i++) {
      const ang = this.rng() * TWO_PI;
      const spd = 48 + this.rng() * 145;
      const maxLife = 0.28 + this.rng() * 0.38;
      this.embers.push({
        x: x + (this.rng() - 0.5) * 8,
        y: y + (this.rng() - 0.5) * 8,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - (35 + this.rng() * 45),
        r: 1.2 + this.rng() * 2.1,
        life: maxLife,
        maxLife,
        hot: this.rng() < 0.45,
      });
    }
    if (this.embers.length > 140) this.embers.splice(0, this.embers.length - 140);
  }

  update(dt) {
    for (let i = this.slashTrail.length - 1; i >= 0; i--) {
      this.slashTrail[i].life -= dt;
      if (this.slashTrail[i].life <= 0) this.slashTrail.splice(i, 1);
    }
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      rp.life -= dt;
      const t = 1 - clamp(rp.life / rp.maxLife, 0, 1);
      rp.r = lerp(8, rp.maxR, 1 - (1 - t) * (1 - t));
      if (rp.life <= 0) this.ripples.splice(i, 1);
    }
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      this.bolts[i].life -= dt;
      if (this.bolts[i].life <= 0) this.bolts.splice(i, 1);
    }
    for (let i = this.embers.length - 1; i >= 0; i--) {
      const em = this.embers[i];
      em.life -= dt;
      if (em.life <= 0) {
        this.embers.splice(i, 1);
        continue;
      }
      em.vx *= 1 - Math.min(1, dt * 2.6);
      em.vy += (-95 + 140 * (1 - em.life / em.maxLife)) * dt;
      em.x += em.vx * dt;
      em.y += em.vy * dt;
    }
  }

  draw(ctx) {
    for (let i = 0; i < this.ripples.length; i++) {
      const rp = this.ripples[i];
      const a = clamp(rp.life / rp.maxLife, 0, 1);
      ctx.save();
      ctx.globalAlpha = a * 0.85;
      ctx.strokeStyle = rp.color;
      ctx.lineWidth = rp.width * (0.4 + 0.6 * a);
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, rp.r, 0, TWO_PI);
      ctx.stroke();
      ctx.restore();
    }

    if (this.bolts.length > 0) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const strokePath = (pts) => {
        if (pts.length < 2) return;
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let k = 1; k < pts.length; k++) {
          ctx.lineTo(pts[k][0], pts[k][1]);
        }
        ctx.stroke();
      };
      for (let i = 0; i < this.bolts.length; i++) {
        const b = this.bolts[i];
        const a = clamp(b.life / b.maxLife, 0, 1);
        const flicker = 0.7 + 0.3 * Math.sin(a * 38 + i * 7);
        const alpha = a * flicker;

        // Outer electric cyan glow
        ctx.strokeStyle = `rgba(38, 224, 255, ${(alpha * 0.72).toFixed(3)})`;
        ctx.lineWidth = b.width * 3.1 * a + 1.2;
        strokePath(b.pts);
        for (let bi = 0; bi < b.branches.length; bi++) {
          ctx.lineWidth = b.width * 2.0 * a + 0.8;
          strokePath(b.branches[bi]);
        }

        // Crisp white-cyan plasma core
        ctx.strokeStyle = `rgba(238, 253, 255, ${(alpha * 0.98).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.85, b.width * 0.95 * a);
        strokePath(b.pts);
        for (let bi = 0; bi < b.branches.length; bi++) {
          ctx.lineWidth = Math.max(0.6, b.width * 0.62 * a);
          strokePath(b.branches[bi]);
        }
      }
      ctx.restore();
    }

    if (this.embers.length > 0) {
      ctx.save();
      ctx.lineCap = 'round';
      for (let i = 0; i < this.embers.length; i++) {
        const em = this.embers[i];
        const a = clamp(em.life / em.maxLife, 0, 1);
        const r = em.r * (0.45 + 0.55 * a);
        // Sizzle tail streak
        const spd = Math.hypot(em.vx, em.vy);
        if (spd > 28) {
          const tail = Math.min(spd * 0.04, 10);
          ctx.strokeStyle = `rgba(255, 118, 22, ${(a * 0.75).toFixed(3)})`;
          ctx.lineWidth = Math.max(0.8, r * 0.9);
          ctx.beginPath();
          ctx.moveTo(em.x - (em.vx / spd) * tail, em.y - (em.vy / spd) * tail);
          ctx.lineTo(em.x, em.y);
          ctx.stroke();
        }
        // Molten ember head
        ctx.fillStyle = em.hot
          ? `rgba(255, 240, 168, ${(a * 0.96).toFixed(3)})`
          : `rgba(255, 134, 34, ${(a * 0.92).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(em.x, em.y, r, 0, TWO_PI);
        ctx.fill();
      }
      ctx.restore();
    }

    if (this.slashTrail.length >= 2) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 1; i < this.slashTrail.length; i++) {
        const p0 = this.slashTrail[i - 1];
        const p1 = this.slashTrail[i];
        const a = clamp(p1.life / p1.maxLife, 0, 1);
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        if (dx * dx + dy * dy > 140 * 140) continue;
        ctx.strokeStyle = `rgba(255, 70, 82, ${a * 0.55})`;
        ctx.lineWidth = 7 * a;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();

        ctx.strokeStyle = `rgba(255, 240, 236, ${a * 0.92})`;
        ctx.lineWidth = 2.1 * a;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}

// =============================================================================
// EKG Oscilloscope — combined multi-heart superposition + faint per-heart leads
// =============================================================================
const EKG_HEART_COLORS = [
  'rgba(92, 232, 255, 0.42)',
  'rgba(255, 198, 92, 0.42)',
  'rgba(220, 146, 255, 0.42)',
  'rgba(255, 128, 168, 0.42)',
  'rgba(136, 255, 180, 0.38)',
  'rgba(255, 164, 96, 0.38)',
];

function ekgBell(p, center, width, amp) {
  const d = (p - center) / width;
  return amp * Math.exp(-d * d);
}

function pqrstSample(phase) {
  const p = ((phase % 1) + 1) % 1;
  return (
    ekgBell(p, 0.12, 0.032, 0.18)
    + ekgBell(p, 0.205, 0.012, -0.22)
    + ekgBell(p, 0.24, 0.015, 1.0)
    + ekgBell(p, 0.275, 0.014, -0.34)
    + ekgBell(p, 0.44, 0.056, 0.30)
  );
}

class EkgScope {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.size = 160;
    this.samples = new Float32Array(this.size);
    this.heartTraces = [];
    for (let i = 0; i < MAX_LOBES; i++) {
      this.heartTraces.push(new Float32Array(this.size));
    }
    this.heartAlive = new Uint8Array(MAX_LOBES);
    this.heartCount = 0;
    this.aliveHearts = 0;
    this.head = 0;
  }

  push(val) {
    this.samples[this.head] = clamp(val, -1.6, 1.8);
    this.head = (this.head + 1) % this.size;
  }

  pushFromOrgans(organs, nOrgans, fallbackCombined = 0) {
    let hIdx = 0;
    let alive = 0;
    let sum = 0;
    const count = Math.max(0, nOrgans | 0);
    for (let i = 0; i < count && hIdx < MAX_LOBES; i++) {
      const o = i * STRIDE_ORGAN;
      if (Math.round(organs[o + 3]) !== ORG_HEART) continue;
      const bpm = organs[o + 11] || 0;
      const phase = organs[o + 5] || 0;
      const isLive = bpm > 0.5;
      this.heartAlive[hIdx] = isLive ? 1 : 0;
      const v = isLive ? pqrstSample(phase) : 0;
      this.heartTraces[hIdx][this.head] = clamp(v, -1.6, 1.8);
      if (isLive) {
        sum += v;
        alive++;
      }
      hIdx++;
    }
    for (let k = hIdx; k < MAX_LOBES; k++) {
      this.heartTraces[k][this.head] = 0;
      this.heartAlive[k] = 0;
    }
    this.heartCount = hIdx;
    this.aliveHearts = alive;
    const combined = alive > 0 ? sum / Math.sqrt(alive) : (hIdx === 0 ? fallbackCombined : 0);
    this.samples[this.head] = clamp(combined, -1.6, 1.8);
    this.head = (this.head + 1) % this.size;
  }

  reset() {
    this.samples.fill(0);
    for (let i = 0; i < MAX_LOBES; i++) {
      this.heartTraces[i].fill(0);
      this.heartAlive[i] = 0;
    }
    this.heartCount = 0;
    this.aliveHearts = 0;
    this.head = 0;
  }

  draw(avgO2, avgInflam, isFlatline = false) {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Subtle oscilloscope grid
    ctx.strokeStyle = isFlatline ? 'rgba(255, 58, 76, 0.12)' : 'rgba(56, 242, 156, 0.08)';
    ctx.lineWidth = 1;
    for (let x = 24; x < w; x += 24) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(0, h * 0.56);
    ctx.lineTo(w, h * 0.56);
    ctx.stroke();

    const baseY = h * 0.56;
    const amp = h * 0.32;
    const stepX = (w - 8) / (this.size - 1);

    if (isFlatline) {
      ctx.save();
      ctx.shadowColor = 'rgba(255, 38, 56, 0.85)';
      ctx.shadowBlur = 12;
      ctx.strokeStyle = '#ff3547';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(4, baseY);
      ctx.lineTo(w - 4, baseY);
      ctx.stroke();
      ctx.fillStyle = '#ffcfd4';
      ctx.beginPath();
      ctx.arc(w - 4, baseY, 2.8, 0, TWO_PI);
      ctx.fill();
      ctx.restore();
      return;
    }

    // Individual heart traces behind the composite waveform when multiple hearts exist
    if (this.heartCount > 1) {
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      for (let hi = 0; hi < this.heartCount; hi++) {
        const trace = this.heartTraces[hi];
        const live = this.heartAlive[hi] === 1;
        ctx.strokeStyle = live
          ? EKG_HEART_COLORS[hi % EKG_HEART_COLORS.length]
          : 'rgba(255, 64, 82, 0.32)';
        ctx.lineWidth = live ? 1.15 : 1.0;
        ctx.setLineDash(live ? [] : [4, 4]);
        ctx.beginPath();
        for (let i = 0; i < this.size; i++) {
          const idx = (this.head + i) % this.size;
          const x = 4 + i * stepX;
          const y = baseY - trace[idx] * amp * 0.86;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    let color = '#38f29c';
    let glow = 'rgba(56, 242, 156, 0.55)';
    if (avgO2 < 0.42) {
      color = '#ff495c';
      glow = 'rgba(255, 73, 92, 0.6)';
    } else if (avgInflam > 0.35) {
      color = '#ffad38';
      glow = 'rgba(255, 173, 56, 0.55)';
    }

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.shadowColor = glow;
    ctx.shadowBlur = 10;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let i = 0; i < this.size; i++) {
      const idx = (this.head + i) % this.size;
      const x = 4 + i * stepX;
      const y = baseY - this.samples[idx] * amp;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    const lastIdx = (this.head + this.size - 1) % this.size;
    const tx = 4 + (this.size - 1) * stepX;
    const ty = baseY - this.samples[lastIdx] * amp;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(tx, ty, 3, 0, TWO_PI);
    ctx.fill();
    ctx.restore();

    // Compact live heart counter badge on chart
    if (this.heartCount > 0) {
      ctx.save();
      ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textBaseline = 'top';
      ctx.fillStyle = this.aliveHearts < this.heartCount
        ? 'rgba(255, 158, 128, 0.9)'
        : 'rgba(182, 255, 224, 0.72)';
      ctx.fillText(`♥ ${this.aliveHearts}/${this.heartCount}`, 6, 4);
      ctx.restore();
    }
  }
}

// =============================================================================
// Arbitrary-Shape Seamless Fused Meat Hull (Marching Squares + 2x Chaikin)
// =============================================================================
function softMin(a, b, k) {
  const h = clamp(0.5 + 0.5 * (b - a) / k, 0, 1);
  return lerp(b, a, h) - k * h * (1 - h);
}

function roundedBoxSdf(x, y, cx, cy, hw, hh, r) {
  const cr = Math.min(r, hw, hh);
  const qx = Math.abs(x - cx) - (hw - cr);
  const qy = Math.abs(y - cy) - (hh - cr);
  const dx = qx > 0 ? qx : 0;
  const dy = qy > 0 ? qy : 0;
  return Math.hypot(dx, dy) + Math.min(Math.max(qx, qy), 0) - cr;
}

// Canonical marching-squares edge key for closed-loop stitching
// orient: 0 = horizontal edge (ix, iy) -> (ix+1, iy), 1 = vertical edge (ix, iy) -> (ix, iy+1)
function msEdgeKey(ix, iy, orient) {
  return (((iy << 11) | (ix & 0x7ff)) << 1) | (orient & 1);
}

// Screen-space Y-down winding: inside (> 0) lies on the RIGHT of directed segment from->to
const MS_TABLE = [
  [],                       // 0
  [[3, 2]],                 // 1: bl
  [[2, 1]],                 // 2: br
  [[3, 1]],                 // 3: bl, br
  [[1, 0]],                 // 4: tr
  null,                     // 5: bl, tr (saddle)
  [[2, 0]],                 // 6: br, tr
  [[3, 0]],                 // 7: bl, br, tr
  [[0, 3]],                 // 8: tl
  [[0, 2]],                 // 9: tl, bl
  null,                     // 10: br, tl (saddle)
  [[0, 1]],                 // 11: tl, bl, br
  [[1, 3]],                 // 12: tl, tr
  [[1, 2]],                 // 13: tl, tr, bl
  [[2, 3]],                 // 14: tl, tr, br
  [],                       // 15
];

function chaikinClosed(pts, passes = 2) {
  let cur = pts;
  for (let p = 0; p < passes; p++) {
    const n = cur.length;
    if (n < 3) break;
    const next = new Array(n * 2);
    for (let i = 0; i < n; i++) {
      const a = cur[i];
      const b = cur[(i + 1) % n];
      next[i * 2] = [0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]];
      next[i * 2 + 1] = [0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]];
    }
    cur = next;
  }
  return cur;
}

function decimateClosed(pts, tol = 1.05) {
  const n = pts.length;
  if (n < 8) return pts;
  const out = [];
  for (let i = 0; i < n; i++) {
    const prev = out.length > 0 ? out[out.length - 1] : pts[n - 1];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const vx = next[0] - prev[0];
    const vy = next[1] - prev[1];
    const vLen = Math.hypot(vx, vy);
    if (vLen < 1e-4) continue;
    const dist = Math.abs((curr[0] - prev[0]) * vy - (curr[1] - prev[1]) * vx) / vLen;
    if (dist > tol || Math.hypot(curr[0] - prev[0], curr[1] - prev[1]) > 42) {
      out.push(curr);
    }
  }
  return out.length >= 4 ? out : pts;
}

function polygonSignedArea(pts) {
  let area = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area * 0.5;
}

function computeClusterBounds(lobes, nLobes) {
  if (nLobes <= 0) {
    return { minX: 460, maxX: 820, minY: 220, maxY: 580, cx: 640, cy: 400 };
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < nLobes; i++) {
    const o = i * STRIDE_LOBE;
    const cx = lobes[o];
    const cy = lobes[o + 1];
    const sc = spawnBounceScale(lobes[o + 17]);
    const hw = lobes[o + 2] * sc;
    const hh = lobes[o + 3] * sc;
    if (cx - hw < minX) minX = cx - hw;
    if (cx + hw > maxX) maxX = cx + hw;
    if (cy - hh < minY) minY = cy - hh;
    if (cy + hh > maxY) maxY = cy + hh;
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
  };
}

function findNearestLobe(lobes, nLobes, x, y) {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < nLobes; i++) {
    const o = i * STRIDE_LOBE;
    const dx = x - lobes[o];
    const dy = y - lobes[o + 1];
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function findHoveredLobe(lobes, nLobes, wx, wy) {
  for (let i = 0; i < nLobes; i++) {
    const o = i * STRIDE_LOBE;
    const cx = lobes[o];
    const cy = lobes[o + 1];
    const hw = lobes[o + 2];
    const hh = lobes[o + 3];
    if (Math.abs(wx - cx) <= hw && Math.abs(wy - cy) <= hh) {
      return i;
    }
  }
  return -1;
}

function distToSegmentSq(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  if (len2 < 0.0001) {
    const ex = px - x0;
    const ey = py - y0;
    return ex * ex + ey * ey;
  }
  const t = clamp(((px - x0) * dx + (py - y0) * dy) / len2, 0, 1);
  const ex = px - (x0 + dx * t);
  const ey = py - (y0 + dy * t);
  return ex * ex + ey * ey;
}

function findInspectTarget(sim, wx, wy) {
  if (!sim) return null;
  const organs = sim.organs;
  const nOrgans = sim.nOrgans || 0;
  const vessels = sim.vessels;
  const nVessels = sim.nVessels || 0;
  const cells = sim.cells;
  const nCells = sim.nCells || 0;

  // 1. Wounds (highest priority: oriented cut segment)
  let bestWound = null;
  let bestWoundD2 = Infinity;
  for (let i = 0; i < nOrgans; i++) {
    const o = i * STRIDE_ORGAN;
    if (Math.round(organs[o + 3]) !== ORG_WOUND) continue;
    const x = organs[o];
    const y = organs[o + 1];
    const r = Math.max(organs[o + 2], 6);
    const rawAngle = organs[o + 10];
    const rawHalfLen = organs[o + 11];
    const angle = Number.isFinite(rawAngle) && rawHalfLen > 0.1 ? rawAngle : (organs[o + 7] || organs[o + 5] || 0);
    const halfL = rawHalfLen > 0.1 ? clamp(rawHalfLen, 10, 34) : r * 1.25;
    const cx = Math.cos(angle) * halfL;
    const cy = Math.sin(angle) * halfL;
    const hitR = Math.max(r + 8, 16);
    const d2 = distToSegmentSq(wx, wy, x - cx, y - cy, x + cx, y + cy);
    if (d2 <= hitR * hitR && d2 < bestWoundD2) {
      bestWoundD2 = d2;
      bestWound = { type: 'wound', index: i, o, x, y, r, angle, halfL };
    }
  }
  if (bestWound) return bestWound;

  // 2. Organs (Heart, Lung, Eye, Mouth)
  let bestOrgan = null;
  let bestOrganD2 = Infinity;
  for (let i = 0; i < nOrgans; i++) {
    const o = i * STRIDE_ORGAN;
    const kind = Math.round(organs[o + 3]);
    if (kind === ORG_WOUND) continue;
    const x = organs[o];
    const y = organs[o + 1];
    const r = Math.max(organs[o + 2], 8);
    const hitR = Math.max(r + 8, 18);
    const dx = wx - x;
    const dy = wy - y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= hitR * hitR && d2 < bestOrganD2) {
      bestOrganD2 = d2;
      bestOrgan = { type: 'organ', kind, index: i, o, x, y, r };
    }
  }
  if (bestOrgan) return bestOrgan;

  // 3. Bacteria (pathogens)
  let bestBac = null;
  let bestBacD2 = 16 * 16;
  for (let i = 0; i < nCells; i++) {
    const o = i * STRIDE_CELL;
    if (Math.round(cells[o + 4]) !== CELL_BAC) continue;
    const x = cells[o];
    const y = cells[o + 1];
    const r = Math.max(cells[o + 2], 4);
    const dx = wx - x;
    const dy = wy - y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= bestBacD2) {
      bestBacD2 = d2;
      bestBac = { type: 'cell', kind: CELL_BAC, index: i, o, x, y, r };
    }
  }
  if (bestBac) return bestBac;

  // 4. Severed / Quarantined Vessels
  let bestDmgVessel = null;
  let bestDmgVesselD2 = Infinity;
  for (let i = 0; i < nVessels; i++) {
    const o = i * STRIDE_VESSEL;
    if (Math.round(vessels[o + 11] || 0) < 1) continue;
    const x0 = vessels[o];
    const y0 = vessels[o + 1];
    const x1 = vessels[o + 2];
    const y1 = vessels[o + 3];
    const r = Math.max(vessels[o + 4], 4);
    const hitR = Math.max(r + 6, 12);
    const d2 = distToSegmentSq(wx, wy, x0, y0, x1, y1);
    if (d2 <= hitR * hitR && d2 < bestDmgVesselD2) {
      bestDmgVesselD2 = d2;
      bestDmgVessel = { type: 'vessel', index: i, o, x0, y0, x1, y1, r };
    }
  }
  if (bestDmgVessel) return bestDmgVessel;

  // 5. Blood Cells (WBC / PLT slightly favored over overlapping RBCs)
  let bestCell = null;
  let bestCellScore = Infinity;
  for (let i = 0; i < nCells; i++) {
    const o = i * STRIDE_CELL;
    const kind = Math.round(cells[o + 4]);
    if (kind !== CELL_ERY && kind !== CELL_THR && kind !== CELL_LEU) continue;
    const x = cells[o];
    const y = cells[o + 1];
    const r = Math.max(cells[o + 2], 3.5);
    const hitR = Math.max(r + 4, 10);
    const dx = wx - x;
    const dy = wy - y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= hitR * hitR) {
      const bias = kind === CELL_ERY ? 12 : 0;
      const score = d2 + bias;
      if (score < bestCellScore) {
        bestCellScore = score;
        bestCell = { type: 'cell', kind, index: i, o, x, y, r };
      }
    }
  }
  if (bestCell) return bestCell;

  // 6. Intact Vessels
  let bestVessel = null;
  let bestVesselD2 = Infinity;
  for (let i = 0; i < nVessels; i++) {
    const o = i * STRIDE_VESSEL;
    const x0 = vessels[o];
    const y0 = vessels[o + 1];
    const x1 = vessels[o + 2];
    const y1 = vessels[o + 3];
    const r = Math.max(vessels[o + 4], 4);
    const hitR = Math.max(r + 4, 10);
    const d2 = distToSegmentSq(wx, wy, x0, y0, x1, y1);
    if (d2 <= hitR * hitR && d2 < bestVesselD2) {
      bestVesselD2 = d2;
      bestVessel = { type: 'vessel', index: i, o, x0, y0, x1, y1, r };
    }
  }
  if (bestVessel) return bestVessel;

  // 7. Lobe fallback
  const lobeIdx = findHoveredLobe(sim.lobes, sim.nLobes, wx, wy);
  if (lobeIdx >= 0) {
    return { type: 'lobe', lobeIdx };
  }
  return null;
}

function computeOpenGraftSlots(lobes, nLobes) {
  if (nLobes <= 0 || nLobes >= MAX_LOBES) return [];
  const slots = [];
  const dirs = [
    [LOBE_PITCH, 0],
    [-LOBE_PITCH, 0],
    [0, LOBE_PITCH],
    [0, -LOBE_PITCH],
  ];
  for (let i = 0; i < nLobes; i++) {
    const o = i * STRIDE_LOBE;
    const cx = lobes[o];
    const cy = lobes[o + 1];
    for (let d = 0; d < 4; d++) {
      const gx = cx + dirs[d][0];
      const gy = cy + dirs[d][1];
      if (gx < 120 || gx > 1160 || gy < 120 || gy > 680) continue;
      // Skip occupied
      let occupied = false;
      for (let j = 0; j < nLobes; j++) {
        const oj = j * STRIDE_LOBE;
        if (Math.hypot(gx - lobes[oj], gy - lobes[oj + 1]) < LOBE_PITCH * 0.55) {
          occupied = true;
          break;
        }
      }
      if (occupied) continue;
      // Deduplicate within 40px
      let dup = false;
      for (let k = 0; k < slots.length; k++) {
        if (Math.hypot(gx - slots[k].x, gy - slots[k].y) < 40) {
          dup = true;
          break;
        }
      }
      if (!dup) slots.push({ x: gx, y: gy });
    }
  }
  return slots;
}

function buildMarchingSquaresHull(lobes, nLobes) {
  const bounds = computeClusterBounds(lobes, nLobes);
  if (nLobes <= 0) {
    const fallback = [[460, 220], [820, 220], [820, 580], [460, 580]];
    return {
      bounds,
      contours: [fallback],
      outerLoop: fallback,
      path: null,
      seams: [],
      lowestLobes: [],
      rightmostLobes: [],
      openSlots: [],
      lobeCount: 0,
    };
  }

  // Extract lobe specs once (scaled by elastic spawn_anim bounce curve + contour seed)
  const specs = new Array(nLobes);
  for (let i = 0; i < nLobes; i++) {
    const o = i * STRIDE_LOBE;
    const sc = spawnBounceScale(lobes[o + 17]);
    const hw = Math.max(12, lobes[o + 2] * sc + 3);
    const hh = Math.max(12, lobes[o + 3] * sc + 3);
    const contourSeed = ((lobes[o + 11] >>> 0) >> 7) & 0x3F;
    const rFactor = 0.35 + ((contourSeed * 17) % 14) / 100; // 0.35..0.48 per-lobe jitter
    specs[i] = {
      idx: i,
      cx: lobes[o],
      cy: lobes[o + 1],
      hw,
      hh,
      rawHw: lobes[o + 2],
      rawHh: lobes[o + 3],
      r: Math.min(hw, hh) * rFactor,
      sc,
      contourSeed,
    };
  }

  // Detect internal seams, lowest lobes (for drips), and rightmost lobes (for nerve cables)
  const seams = [];
  const lowestLobes = [];
  const rightmostLobes = [];
  for (let i = 0; i < nLobes; i++) {
    const a = specs[i];
    let hasBelow = false;
    let hasRight = false;
    for (let j = 0; j < nLobes; j++) {
      if (i === j) continue;
      const b = specs[j];
      const dx = b.cx - a.cx;
      const dy = b.cy - a.cy;
      if (Math.abs(dx) < LOBE_PITCH * 0.6 && dy > LOBE_PITCH * 0.5 && dy < LOBE_PITCH * 1.4) {
        hasBelow = true;
      }
      if (Math.abs(dy) < LOBE_PITCH * 0.6 && dx > LOBE_PITCH * 0.5 && dx < LOBE_PITCH * 1.4) {
        hasRight = true;
      }
      if (j > i) {
        const isHorizPair = Math.abs(Math.abs(dx) - LOBE_PITCH) < 42 && Math.abs(dy) < 40;
        const isVertPair = Math.abs(Math.abs(dy) - LOBE_PITCH) < 42 && Math.abs(dx) < 40;
        if (isHorizPair || isVertPair) {
          seams.push({
            mx: (a.cx + b.cx) * 0.5,
            my: (a.cy + b.cy) * 0.5,
            vertical: isHorizPair,
            halfLen: isHorizPair ? Math.min(a.hh, b.hh) * 0.92 : Math.min(a.hw, b.hw) * 0.92,
          });
        }
      }
    }
    if (!hasBelow) lowestLobes.push(a);
    if (!hasRight) rightmostLobes.push(a);
  }

  // Marching squares over tight padded world grid (~10-12px step -> crisp organic contours in <0.4ms)
  const pad = 48;
  const gMinX = bounds.minX - pad;
  const gMinY = bounds.minY - pad;
  const gMaxX = bounds.maxX + pad;
  const gMaxY = bounds.maxY + pad;
  const gW = Math.max(gMaxX - gMinX, 60);
  const gH = Math.max(gMaxY - gMinY, 60);
  const cellStep = Math.max(10, Math.min(14, Math.max(gW, gH) / 88));
  const cols = Math.ceil(gW / cellStep) + 1;
  const rows = Math.ceil(gH / cellStep) + 1;
  const field = new Float32Array(cols * rows);
  const filletK = 28;

  for (let iy = 0; iy < rows; iy++) {
    const wy = gMinY + iy * cellStep;
    const rowOff = iy * cols;
    for (let ix = 0; ix < cols; ix++) {
      const wx = gMinX + ix * cellStep;
      let dMin = 1e9;
      for (let i = 0; i < nLobes; i++) {
        const s = specs[i];
        const dx = wx - s.cx;
        const dy = wy - s.cy;
        const dist = Math.hypot(dx, dy);
        const seed = s.contourSeed;
        const a = Math.atan2(dy, dx);
        const warp =
          (Math.cos(a * 3 + seed) * 7.0 +
            Math.sin(a * 5 - seed * 1.7) * 4.5 +
            Math.cos(a * 2 + seed * 0.6) * 5.8) *
          smoothstep(0, 32, dist);
        const d = roundedBoxSdf(wx, wy, s.cx, s.cy, s.hw, s.hh, s.r) + warp;
        dMin = i === 0 ? d : softMin(dMin, d, filletK);
      }
      // Positive inside, negative outside
      field[rowOff + ix] = -dMin;
    }
  }

  // Guarantee strict outer border negativity so every contour loop closes cleanly
  for (let ix = 0; ix < cols; ix++) {
    field[ix] = Math.min(field[ix], -1);
    field[(rows - 1) * cols + ix] = Math.min(field[(rows - 1) * cols + ix], -1);
  }
  for (let iy = 0; iy < rows; iy++) {
    field[iy * cols] = Math.min(field[iy * cols], -1);
    field[iy * cols + (cols - 1)] = Math.min(field[iy * cols + (cols - 1)], -1);
  }

  const edgePos = new Map();
  const nextEdge = new Map();

  const interp = (v0, v1) => {
    const denom = v0 - v1;
    if (Math.abs(denom) < 1e-6) return 0.5;
    return clamp(v0 / denom, 0.02, 0.98);
  };

  for (let iy = 0; iy < rows - 1; iy++) {
    const r0 = iy * cols;
    const r1 = (iy + 1) * cols;
    const y0 = gMinY + iy * cellStep;
    const y1 = y0 + cellStep;
    for (let ix = 0; ix < cols - 1; ix++) {
      const tl = field[r0 + ix];
      const tr = field[r0 + ix + 1];
      const bl = field[r1 + ix];
      const br = field[r1 + ix + 1];
      const mask = (bl > 0 ? 1 : 0) | (br > 0 ? 2 : 0) | (tr > 0 ? 4 : 0) | (tl > 0 ? 8 : 0);
      if (mask === 0 || mask === 15) continue;

      let segs;
      if (mask === 5) {
        segs = (tl + tr + br + bl) * 0.25 > 0 ? [[3, 0], [1, 2]] : [[3, 2], [1, 0]];
      } else if (mask === 10) {
        segs = (tl + tr + br + bl) * 0.25 > 0 ? [[0, 1], [2, 3]] : [[0, 3], [2, 1]];
      } else {
        segs = MS_TABLE[mask];
      }

      const x0 = gMinX + ix * cellStep;
      const x1 = x0 + cellStep;

      const getEdge = (side) => {
        if (side === 0) {
          const k = msEdgeKey(ix, iy, 0);
          if (!edgePos.has(k)) edgePos.set(k, [x0 + interp(tl, tr) * cellStep, y0]);
          return k;
        }
        if (side === 1) {
          const k = msEdgeKey(ix + 1, iy, 1);
          if (!edgePos.has(k)) edgePos.set(k, [x1, y0 + interp(tr, br) * cellStep]);
          return k;
        }
        if (side === 2) {
          const k = msEdgeKey(ix, iy + 1, 0);
          if (!edgePos.has(k)) edgePos.set(k, [x0 + interp(bl, br) * cellStep, y1]);
          return k;
        }
        const k = msEdgeKey(ix, iy, 1);
        if (!edgePos.has(k)) edgePos.set(k, [x0, y0 + interp(tl, bl) * cellStep]);
        return k;
      };

      for (let s = 0; s < segs.length; s++) {
        const ka = getEdge(segs[s][0]);
        const kb = getEdge(segs[s][1]);
        nextEdge.set(ka, kb);
      }
    }
  }

  // Stitch directed edge graph into smooth closed loops + 2 Chaikin corner-cutting passes
  const visited = new Set();
  const contours = [];
  let outerLoop = null;
  let maxAbsArea = -1;

  for (const startKey of nextEdge.keys()) {
    if (visited.has(startKey)) continue;
    const raw = [];
    let cur = startKey;
    let guard = 0;
    while (cur !== undefined && !visited.has(cur) && guard < 12000) {
      visited.add(cur);
      const pt = edgePos.get(cur);
      if (pt) raw.push(pt);
      cur = nextEdge.get(cur);
      guard++;
    }
    if (raw.length < 4) continue;
    const smooth = chaikinClosed(decimateClosed(raw, 0.9), 2);
    contours.push(smooth);
    const absArea = Math.abs(polygonSignedArea(smooth));
    if (absArea > maxAbsArea) {
      maxAbsArea = absArea;
      outerLoop = smooth;
    }
  }

  if (contours.length === 0) {
    const fallback = [
      [bounds.minX, bounds.minY],
      [bounds.maxX, bounds.minY],
      [bounds.maxX, bounds.maxY],
      [bounds.minX, bounds.maxY],
    ];
    contours.push(fallback);
    outerLoop = fallback;
  }

  let path = null;
  if (typeof Path2D !== 'undefined') {
    path = new Path2D();
    for (let c = 0; c < contours.length; c++) {
      const pts = contours[c];
      if (pts.length < 3) continue;
      path.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) {
        path.lineTo(pts[i][0], pts[i][1]);
      }
      path.closePath();
    }
  }

  return {
    bounds,
    contours,
    outerLoop,
    path,
    seams,
    lowestLobes,
    rightmostLobes,
    openSlots: computeOpenGraftSlots(lobes, nLobes),
    lobeCount: nLobes,
  };
}

class HullCache {
  constructor() {
    this.key = '';
    this.hull = null;
  }

  get(lobes, nLobes) {
    let key = String(nLobes);
    let animating = false;
    for (let i = 0; i < nLobes; i++) {
      const o = i * STRIDE_LOBE;
      key += `|${Math.round(lobes[o])},${Math.round(lobes[o + 1])},${Math.round(lobes[o + 2])},${Math.round(lobes[o + 3])},${(lobes[o + 11] || 0) >>> 0}`;
      if ((lobes[o + 17] ?? 1) < 0.999) animating = true;
    }
    if (!animating && this.hull && this.key === key) {
      return this.hull;
    }
    const hull = buildMarchingSquaresHull(lobes, nLobes);
    this.key = animating ? '' : key;
    this.hull = hull;
    return hull;
  }
}
// =============================================================================
// Layer Renderers
// =============================================================================
class BloodstreamRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.hullCache = new HullCache();
    this.spray = new SpraySystem();
    this.sludge = new SludgeGraftSystem();
    this.fx = new FxSystem();

    this.vw = 1280;
    this.vh = 800;
    this.dpr = 1;
    this.baseScale = 1;
    this.scale = 1;
    this.camX = WORLD_W * 0.5;
    this.camY = WORLD_H * 0.5;
    this.camZoom = 1.0;
    this.offsetX = 0;
    this.offsetY = 0;

    this._hull = null;
    this._lobeEyes = new Map();
    this._lobeMouths = new Map();
  }

  setCamera(camX, camY, camZoom) {
    this.camX = camX;
    this.camY = camY;
    this.camZoom = Math.max(0.1, camZoom);
    this.scale = this.baseScale * this.camZoom;
    this.offsetX = this.vw * 0.5 - this.camX * this.scale;
    this.offsetY = this.vh * 0.5 - this.camY * this.scale;
  }

  resize(width, height) {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = typeof width === 'number' && width > 0 ? width : window.innerWidth;
    const h = typeof height === 'number' && height > 0 ? height : window.innerHeight;
    this.vw = Math.max(w, 1);
    this.vh = Math.max(h, 1);
    this.canvas.width = Math.round(this.vw * this.dpr);
    this.canvas.height = Math.round(this.vh * this.dpr);
    this.canvas.style.width = `${this.vw}px`;
    this.canvas.style.height = `${this.vh}px`;

    // Matches shaders.wgsl world_to_ndc pixel-for-pixel!
    this.baseScale = Math.min(this.vw / WORLD_W, this.vh / WORLD_H);
    this.setCamera(this.camX, this.camY, this.camZoom);
  }

  clientToWorld(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const lx = clientX - rect.left;
    const ly = clientY - rect.top;
    return [
      (lx - this.offsetX) / this.scale,
      (ly - this.offsetY) / this.scale,
    ];
  }

  updateAmbient(dt, sim, time = 0) {
    this.spray.emitFromSevered(dt, sim.vessels, sim.nVessels, sim.lobes, sim.nLobes, time);
    this.sludge.update(dt, sim.lobes, sim.nLobes);
    this.fx.update(dt);
  }

  render(sim, state, time) {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.vw, this.vh);

    ctx.save();
    ctx.translate(this.offsetX, this.offsetY);
    ctx.scale(this.scale, this.scale);

    const hull = this.hullCache.get(sim.lobes, sim.nLobes);
    this._hull = hull;

    // Crisp lobe accessories layered above WebGPU scene
    this.drawLobeAccessories(ctx, sim.lobes, sim.nLobes, sim.organs, sim.nOrgans, time, state);

    // Viscous slurpy graft mucus tendrils, globs & popping bubbles
    this.sludge.draw(ctx, sim.lobes, sim.nLobes, time);

    // Pressure-driven arterial spray arcs/droplets from severed vessels
    this.spray.draw(ctx);

    // Optional live ECS debug overlays (Grid2D, vessels, ChildOf, AOI, labels)
    if (state.debugOpen) {
      drawEcsDebugOverlays(
        ctx,
        sim,
        hull,
        state.debugLayers || DEFAULT_DEBUG_LAYERS,
        this.camZoom,
        state.cursorX,
        state.cursorY,
        state.pointerInCanvas,
        time,
      );
    }

    // Interactive graft ghosts / sever surgical outline
    if (state.tool === TOOL_GRAFT) {
      this.drawGraftGhosts(ctx, hull.openSlots, state.cursorX, state.cursorY, state.pointerInCanvas, time);
    } else if (state.tool === TOOL_SEVER && state.pointerInCanvas) {
      const hIdx = findHoveredLobe(sim.lobes, sim.nLobes, state.cursorX, state.cursorY);
      if (hIdx >= 0) {
        this.drawSeverHighlight(ctx, sim.lobes, hIdx, sim.nLobes <= 1, time);
      }
    }

    // Interactive FX, inspect target highlight & active cursor reticle (hidden on touch)
    const inspectTarget = (
      state.tool === TOOL_INSPECT
      && state.pointerInCanvas
      && !state.scrubbing
      && !state.panning
    )
      ? findInspectTarget(sim, state.cursorX, state.cursorY)
      : null;

    if (inspectTarget) {
      this.drawInspectHighlight(ctx, inspectTarget, sim, time);
    }

    this.fx.draw(ctx);
    if (state.pointerInCanvas && !state.scrubbing && state.lastPointerType !== 'touch') {
      this.drawReticle(ctx, state.cursorX, state.cursorY, state.tool, state.pointerDown, time);
    }

    ctx.restore();

    // Screen-space hover tooltip (strictly only when Inspect tool is active)
    if (inspectTarget) {
      const sx = this.offsetX + state.cursorX * this.scale;
      const sy = this.offsetY + state.cursorY * this.scale;
      this.drawInspectTooltip(ctx, inspectTarget, sim, sx, sy);
    }

    ctx.restore();
  }

  _shudderOffset(lobes, nLobes, lobeIdx, time) {
    if (lobeIdx < 0 || lobeIdx >= nLobes) return [0, 0];
    const o = lobeIdx * STRIDE_LOBE;
    const deathCause = Math.round(lobes[o + 15] || 0);
    const deathAnim = clamp(lobes[o + 16] || 0, 0, 1);
    if (deathCause > 0 && deathAnim < 0.35) {
      const mag = (1 - deathAnim / 0.35) * 4.5;
      return [
        Math.sin(time * 58 + lobeIdx * 3.1) * mag,
        Math.cos(time * 51 + lobeIdx * 1.7) * mag * 0.85,
      ];
    }
    return [0, 0];
  }

  drawLobeAccessories(ctx, lobes, nLobes, organs, nOrgans, time, state = null) {
    if (nLobes <= 0) return;

    const skinOp = state && Number.isFinite(state.skinOpacity) ? state.skinOpacity : 0.48;
    const faceAlpha = clamp(skinOp / 0.48, 0, 1);
    if (faceAlpha < 0.005) return;

    const lobeEyes = this._lobeEyes;
    const lobeMouths = this._lobeMouths;
    lobeEyes.clear();
    lobeMouths.clear();

    for (let i = 0; i < nOrgans; i++) {
      const o = i * STRIDE_ORGAN;
      const kind = Math.round(organs[o + 3]);
      if (kind === ORG_EYE) {
        const lobeIdx = Math.round(organs[o + 4]);
        let grp = lobeEyes.get(lobeIdx);
        if (!grp) {
          grp = { left: -1, right: -1, monocle: -1, patch: -1, all: [] };
          lobeEyes.set(lobeIdx, grp);
        }
        const gCode = Math.round(organs[o + 10] || 0);
        if (gCode === 1) grp.left = o;
        else if (gCode === 2) grp.right = o;
        else if (gCode === 3) grp.monocle = o;
        else if (gCode === 4) grp.patch = o;
        grp.all.push(o);
      } else if (kind === ORG_MOUTH) {
        const lobeIdx = Math.round(organs[o + 4]);
        lobeMouths.set(lobeIdx, o);
      }
    }

    const threatActive = Boolean(
      state && state.pointerInCanvas && (state.tool === TOOL_SCALPEL || state.tool === TOOL_CAUTERIZE),
    );
    const threatX = threatActive ? state.cursorX : 0;
    const threatY = threatActive ? state.cursorY : 0;

    ctx.save();
    ctx.globalAlpha *= faceAlpha;

    for (let i = 0; i < nLobes; i++) {
      const lo = i * STRIDE_LOBE;
      const { accessoryId } = decodeLobeFlags(lobes[lo + 11]);
      if (accessoryId === 0 || accessoryId > 11) continue;

      const cx = lobes[lo];
      const cy = lobes[lo + 1];
      const sc = spawnBounceScale(lobes[lo + 17]);
      const hw = lobes[lo + 2] * sc;
      const hh = lobes[lo + 3] * sc;
      const isDead = Math.round(lobes[lo + 15] || 0) > 0;
      const [sx, sy] = this._shudderOffset(lobes, nLobes, i, time);
      const grp = lobeEyes.get(i) || { left: -1, right: -1, monocle: -1, patch: -1, all: [] };
      const mouthIdx = lobeMouths.has(i) ? lobeMouths.get(i) : -1;
      const mood = isDead ? -0.95 : (mouthIdx >= 0 ? clamp(organs[mouthIdx + 6] || 0, -1, 1) : 0);

      let panic = 0;
      if (!isDead && threatActive) {
        const d = Math.hypot(threatX - cx, threatY - cy);
        if (d < 190) panic = clamp(1 - d / 190, 0, 1);
      }

      // Pair helper for glasses / reading specs
      const pair = () => {
        if (grp.left >= 0 && grp.right >= 0) return [grp.left, grp.right];
        if (grp.all.length >= 2) {
          const a = grp.all[0];
          const b = grp.all[1];
          return organs[a] <= organs[b] ? [a, b] : [b, a];
        }
        return [grp.left, grp.right];
      };

      switch (accessoryId) {
        case 1: {
          // Gold Wireframe Glasses
          const [lEye, rEye] = pair();
          if (lEye >= 0 && rEye >= 0) {
            this.drawUnifiedGlasses(ctx, organs, lEye, rEye, time, isDead, sx, sy);
          } else {
            const only = lEye >= 0 ? lEye : (rEye >= 0 ? rEye : (grp.all[0] ?? -1));
            if (only >= 0) this.drawSingleGlassesFallback(ctx, organs, only, time, isDead, sx, sy);
          }
          break;
        }
        case 2: {
          // Brass Monocle + dangling chain
          let target = grp.monocle;
          if (target < 0 && grp.all.length > 0) {
            target = grp.all.reduce((best, cur) => (organs[cur] > organs[best] ? cur : best), grp.all[0]);
          }
          this.drawMonocle(ctx, organs, target, cx + sx + hw * 0.28, cy + sy - hh * 0.14, time, isDead, sx, sy);
          break;
        }
        case 3:
          // Tilted Surgical Band-Aid
          this.drawBandAid(ctx, cx + sx + hw * 0.26, cy + sy - hh * 0.56, hw, hh, isDead, i);
          break;
        case 4:
          // Bent Mini Gold Crown
          this.drawMiniCrown(ctx, cx + sx - hw * 0.06, cy + sy - hh * 0.88, hw, hh, time, isDead);
          break;
        case 5:
          // Forehead Surgical Sutures
          this.drawSurgicalSutures(ctx, cx + sx, cy + sy - hh * 0.54, hw, hh, isDead, i);
          break;
        case 6:
          // Twin Glowing Bio-Antennae
          this.drawBioAntennae(ctx, cx + sx, cy + sy - hh * 0.86, hw, hh, time, isDead, i);
          break;
        case 7:
          // Bushy Fleshy Eyebrows
          this.drawFleshyEyebrows(ctx, organs, grp.all, cx + sx, cy + sy, hw, hh, mood, panic, isDead, sx, sy);
          break;
        case 8: {
          // Half-Moon Silver Reading Specs
          const [lEye, rEye] = pair();
          this.drawHalfMoonSpecs(ctx, organs, lEye, rEye, cx + sx, cy + sy - hh * 0.12, hw, time, isDead, sx, sy);
          break;
        }
        case 9:
          // Twin Stubby Fleshy Bio-Horns
          this.drawBioHorns(ctx, cx + sx, cy + sy - hh * 0.84, hw, hh, isDead);
          break;
        case 10: {
          // Stitched Dark Eye Patch + strap
          let target = grp.patch;
          if (target < 0 && grp.all.length > 0) {
            target = grp.all.reduce((best, cur) => (organs[cur] < organs[best] ? cur : best), grp.all[0]);
          }
          this.drawEyePatch(ctx, organs, target, cx + sx, cy + sy, hw, hh, isDead, sx, sy);
          break;
        }
        case 11: {
          // Metallic Bio-Collar / Bow-Clip below mouth
          const mx = mouthIdx >= 0 ? organs[mouthIdx] + sx : cx + sx;
          const my = mouthIdx >= 0 ? organs[mouthIdx + 1] + sy + Math.max(organs[mouthIdx + 2], 10) * 1.45 : cy + sy + hh * 0.56;
          this.drawBioBowCollar(ctx, mx, my, hw, time, isDead);
          break;
        }
        default:
          break;
      }
    }

    ctx.restore();
  }

  drawUnifiedGlasses(ctx, organs, lo, ro, time, isDead = false, sx = 0, sy = 0) {
    let lx = organs[lo] + sx, ly = organs[lo + 1] + sy;
    let rx = organs[ro] + sx, ry = organs[ro + 1] + sy;
    if (lx > rx) {
      const tx = lx, ty = ly;
      lx = rx; ly = ry;
      rx = tx; ry = ty;
    }
    const lr = Math.max(organs[lo + 2], 7);
    const rr = Math.max(organs[ro + 2], 7);
    const rAvg = (lr + rr) * 0.5;
    const dx = rx - lx;
    const dy = ry - ly;
    const sep = Math.max(Math.hypot(dx, dy), rAvg * 2.2);
    const mx = (lx + rx) * 0.5;
    const my = (ly + ry) * 0.5;
    const angle = clamp(Math.atan2(dy, dx), -0.22, 0.22) + (isDead ? 0.06 : 0);

    const maxLensW = Math.max(rAvg * 1.65, sep - 6);
    const lensW = clamp(sep * 0.78, Math.min(rAvg * 1.9, maxLensW), Math.min(rAvg * 2.55, maxLensW));
    const bridgeGap = Math.max(6, sep - lensW);
    const lensH = clamp(rAvg * 2.04, 22, lensW * 0.86);
    const cr = Math.min(lensW, lensH) * 0.18;
    const lCx = -(bridgeGap * 0.5 + lensW * 0.5);
    const rCx = (bridgeGap * 0.5 + lensW * 0.5);

    const drawLensRect = (cx) => {
      ctx.beginPath();
      ctx.roundRect(cx - lensW * 0.5, -lensH * 0.5, lensW, lensH, cr);
    };

    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(angle);
    const shimmer = isDead ? 0.56 : (0.88 + 0.12 * Math.sin(time * 2.1));

    ctx.save();
    ctx.translate(1.5, 3.2);
    ctx.strokeStyle = 'rgba(24, 3, 5, 0.48)';
    ctx.lineWidth = Math.max(3.2, rAvg * 0.16);
    drawLensRect(lCx); ctx.stroke();
    drawLensRect(rCx); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(lCx + lensW * 0.5, -lensH * 0.14);
    ctx.quadraticCurveTo(0, -lensH * 0.28, rCx - lensW * 0.5, -lensH * 0.14);
    ctx.stroke();
    ctx.restore();

    for (const cx of [lCx, rCx]) {
      drawLensRect(cx);
      ctx.fillStyle = isDead ? 'rgba(180, 190, 200, 0.08)' : 'rgba(204, 236, 255, 0.09)';
      ctx.fill();
    }

    const goldStroke = isDead ? `rgba(162, 138, 92, ${shimmer})` : `rgba(245, 200, 82, ${shimmer})`;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#6f480e';
    ctx.lineWidth = Math.max(3.8, rAvg * 0.16);
    ctx.beginPath();
    ctx.moveTo(lCx + lensW * 0.5, -lensH * 0.14);
    ctx.quadraticCurveTo(0, -lensH * 0.3, rCx - lensW * 0.5, -lensH * 0.14);
    ctx.stroke();
    ctx.strokeStyle = goldStroke;
    ctx.lineWidth = Math.max(2.2, rAvg * 0.1);
    ctx.stroke();

    for (const cx of [lCx, rCx]) {
      drawLensRect(cx);
      ctx.strokeStyle = '#6f480e';
      ctx.lineWidth = Math.max(4.0, rAvg * 0.18);
      ctx.stroke();
      drawLensRect(cx);
      ctx.strokeStyle = goldStroke;
      ctx.lineWidth = Math.max(2.4, rAvg * 0.11);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawSingleGlassesFallback(ctx, organs, o, time, isDead = false, sx = 0, sy = 0) {
    const x = organs[o] + sx;
    const y = organs[o + 1] + sy;
    const r = Math.max(organs[o + 2], 7);
    const fw = r * 1.28;
    const fh = r * 1.06;
    const cr = r * 0.2;
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = 'rgba(204, 236, 255, 0.08)';
    ctx.beginPath();
    ctx.roundRect(-fw, -fh, fw * 2, fh * 2, cr);
    ctx.fill();
    ctx.strokeStyle = '#6f480e';
    ctx.lineWidth = Math.max(3.6, r * 0.15);
    ctx.stroke();
    ctx.strokeStyle = isDead ? 'rgba(162, 138, 92, 0.6)' : 'rgba(245, 200, 82, 0.92)';
    ctx.lineWidth = Math.max(2.2, r * 0.095);
    ctx.stroke();
    ctx.restore();
  }

  drawMonocle(ctx, organs, targetIdx, fallbackX, fallbackY, time, isDead = false, sx = 0, sy = 0) {
    const x = targetIdx >= 0 ? organs[targetIdx] + sx : fallbackX;
    const y = targetIdx >= 0 ? organs[targetIdx + 1] + sy : fallbackY;
    const r = targetIdx >= 0 ? Math.max(organs[targetIdx + 2], 8) * 1.28 : 22;

    ctx.save();
    ctx.translate(x, y);

    // Subtle glass drop shadow
    ctx.strokeStyle = 'rgba(22, 3, 5, 0.45)';
    ctx.lineWidth = 4.2;
    ctx.beginPath();
    ctx.arc(1.8, 3.0, r, 0, TWO_PI);
    ctx.stroke();

    // Tinted glass disc + diagonal reflection
    ctx.fillStyle = isDead ? 'rgba(170, 180, 188, 0.14)' : 'rgba(210, 242, 232, 0.14)';
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TWO_PI);
    ctx.fill();
    ctx.strokeStyle = isDead ? 'rgba(210, 218, 224, 0.25)' : 'rgba(255, 250, 224, 0.48)';
    ctx.lineWidth = 2.1;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.72, -2.55, -1.78);
    ctx.stroke();

    // Beveled brass rim
    const shimmer = isDead ? 0.62 : 0.9 + 0.1 * Math.sin(time * 2.4);
    ctx.strokeStyle = '#5c3c12';
    ctx.lineWidth = 5.0;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TWO_PI);
    ctx.stroke();
    ctx.strokeStyle = isDead ? `rgba(148, 128, 92, ${shimmer})` : `rgba(224, 174, 72, ${shimmer})`;
    ctx.lineWidth = 2.8;
    ctx.stroke();

    // Lug + dangling beaded brass chain
    const lugX = r * 0.96;
    const lugY = r * 0.26;
    ctx.fillStyle = isDead ? '#907c58' : '#e0ae48';
    ctx.strokeStyle = '#4e310c';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(lugX, lugY, 3.4, 0, TWO_PI);
    ctx.fill();
    ctx.stroke();

    const sway = isDead ? 0 : Math.sin(time * 2.6) * 4.2;
    const cpx = lugX + 18 + sway * 0.6;
    const cpy = lugY + 26;
    const ex = lugX + 6 + sway;
    const ey = lugY + 52;
    ctx.strokeStyle = '#593a12';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(lugX, lugY);
    ctx.quadraticCurveTo(cpx, cpy, ex, ey);
    ctx.stroke();
    ctx.strokeStyle = isDead ? '#a69168' : '#f2c864';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([2.2, 3.2]);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.restore();
  }

  drawBandAid(ctx, x, y, hw, hh, isDead = false, seed = 0) {
    const w = clamp(hw * 0.56, 36, 62);
    const h = clamp(hh * 0.22, 16, 25);
    const rot = -0.28 + ((seed % 3) - 1) * 0.08;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);

    // Shadow
    ctx.fillStyle = 'rgba(20, 2, 6, 0.42)';
    ctx.beginPath();
    ctx.roundRect(-w * 0.5 + 2, -h * 0.5 + 3, w, h, h * 0.42);
    ctx.fill();

    // Flesh-beige strip
    ctx.fillStyle = isDead ? '#a2928a' : '#e2b99b';
    ctx.strokeStyle = isDead ? '#5a4e4a' : '#8a5842';
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.roundRect(-w * 0.5, -h * 0.5, w, h, h * 0.42);
    ctx.fill();
    ctx.stroke();

    // Center stitched gauze pad
    const pw = w * 0.36;
    const ph = h * 0.72;
    ctx.fillStyle = isDead ? '#b8b0ac' : '#f2dfd0';
    ctx.strokeStyle = isDead ? '#756864' : '#b2856c';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.roundRect(-pw * 0.5, -ph * 0.5, pw, ph, 3);
    ctx.fill();
    ctx.stroke();

    // Tiny breathing air holes
    ctx.fillStyle = isDead ? 'rgba(62, 54, 54, 0.55)' : 'rgba(130, 82, 60, 0.52)';
    for (const side of [-1, 1]) {
      for (const row of [-0.22, 0.22]) {
        for (const col of [0.28, 0.38]) {
          ctx.beginPath();
          ctx.arc(side * w * col, h * row, 1.25, 0, TWO_PI);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  drawMiniCrown(ctx, x, y, hw, hh, time, isDead = false) {
    const w = clamp(hw * 0.52, 42, 62);
    const h = clamp(hh * 0.3, 24, 34);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-0.14 + (isDead ? 0.26 : Math.sin(time * 1.4) * 0.025));

    // Soft shadow onto top forehead
    ctx.fillStyle = 'rgba(20, 4, 8, 0.45)';
    ctx.beginPath();
    ctx.moveTo(-w * 0.46 + 2, 6);
    ctx.lineTo(-w * 0.56 + 2, -h + 4);
    ctx.lineTo(-w * 0.2 + 2, -h * 0.38 + 4);
    ctx.lineTo(2, -h * 1.12 + 4);
    ctx.lineTo(w * 0.2 + 2, -h * 0.38 + 4);
    ctx.lineTo(w * 0.56 + 2, -h * 0.92 + 4);
    ctx.lineTo(w * 0.46 + 2, 6);
    ctx.closePath();
    ctx.fill();

    // Metallic gold body
    const grad = ctx.createLinearGradient(-w * 0.5, -h, w * 0.5, 4);
    if (isDead) {
      grad.addColorStop(0, '#a6966e');
      grad.addColorStop(0.5, '#7c6e4e');
      grad.addColorStop(1, '#544834');
    } else {
      grad.addColorStop(0, '#ffe884');
      grad.addColorStop(0.45, '#f2b830');
      grad.addColorStop(1, '#9e670e');
    }
    ctx.fillStyle = grad;
    ctx.strokeStyle = isDead ? '#3d3426' : '#643d06';
    ctx.lineWidth = 2.0;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(-w * 0.46, 3);
    ctx.lineTo(-w * 0.56, -h);
    ctx.lineTo(-w * 0.2, -h * 0.38);
    ctx.lineTo(0, -h * 1.14);
    ctx.lineTo(w * 0.2, -h * 0.38);
    ctx.lineTo(w * 0.56, -h * 0.9);
    ctx.lineTo(w * 0.46, 3);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Tiny tip balls
    ctx.fillStyle = isDead ? '#a6966e' : '#ffea94';
    for (const [tx, ty] of [[-w * 0.56, -h], [0, -h * 1.14], [w * 0.56, -h * 0.9]]) {
      ctx.beginPath();
      ctx.arc(tx, ty, 3.0, 0, TWO_PI);
      ctx.fill();
      ctx.stroke();
    }

    // Ruby & emerald studs
    const jewels = [
      [-w * 0.24, -4, isDead ? '#75464c' : '#ff2e4c'],
      [0, -5, isDead ? '#486e5e' : '#26f092'],
      [w * 0.24, -4, isDead ? '#75464c' : '#ff2e4c'],
    ];
    for (const [jx, jy, col] of jewels) {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(jx, jy, 2.7, 0, TWO_PI);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.beginPath();
      ctx.arc(jx - 0.8, jy - 0.8, 0.9, 0, TWO_PI);
      ctx.fill();
    }
    ctx.restore();
  }

  drawSurgicalSutures(ctx, x, y, hw, hh, isDead = false, seed = 0) {
    const len = clamp(hw * 0.62, 42, 68);
    const tilt = ((seed % 2) === 0 ? -0.18 : 0.16);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(tilt);

    // Bruised surgical halo
    ctx.strokeStyle = isDead ? 'rgba(48, 38, 52, 0.45)' : 'rgba(92, 12, 24, 0.42)';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-len * 0.5, 2);
    ctx.quadraticCurveTo(0, -hh * 0.08, len * 0.5, 2);
    ctx.stroke();

    // Dark recessed incision seam
    ctx.strokeStyle = isDead ? '#241a26' : '#3d0710';
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    ctx.moveTo(-len * 0.5, 2);
    ctx.quadraticCurveTo(0, -hh * 0.08, len * 0.5, 2);
    ctx.stroke();

    // 6 metallic surgical staple stitches
    const count = 6;
    for (let k = 0; k < count; k++) {
      const t = (k + 0.5) / count;
      const sx = lerp(-len * 0.44, len * 0.44, t);
      const sy = (1 - 4 * (t - 0.5) * (t - 0.5)) * (-hh * 0.06) + 2;
      // Puncture dimples
      ctx.fillStyle = 'rgba(26, 4, 8, 0.72)';
      ctx.beginPath();
      ctx.arc(sx, sy - 6.5, 1.5, 0, TWO_PI);
      ctx.arc(sx, sy + 6.5, 1.5, 0, TWO_PI);
      ctx.fill();
      // Staple bar
      ctx.strokeStyle = '#383d46';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(sx, sy - 6.5);
      ctx.lineTo(sx, sy + 6.5);
      ctx.stroke();
      ctx.strokeStyle = isDead ? '#969da6' : '#e4eef8';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    ctx.restore();
  }

  drawBioAntennae(ctx, x, y, hw, hh, time, isDead = false, seed = 0) {
    const spread = clamp(hw * 0.34, 24, 38);
    const stalkH = clamp(hh * 0.44, 36, 52);
    const pulse = isDead ? 0.25 : 0.75 + 0.25 * Math.sin(time * 5.2 + seed);
    ctx.save();
    ctx.translate(x, y);

    for (const side of [-1, 1]) {
      const sway = isDead ? side * 12 : Math.sin(time * 3.1 + seed + side * 0.9) * 5.5;
      const bx = side * spread;
      const cx = side * (spread + 18) + sway * 0.4;
      const cy = -stalkH * 0.65;
      const tx = side * (spread + 14) + sway;
      const ty = -stalkH + (isDead ? 14 : 0);

      // Fleshy root collar
      ctx.fillStyle = isDead ? '#4f3e48' : '#8a1c2d';
      ctx.beginPath();
      ctx.ellipse(bx, 4, 8, 4.5, 0, 0, TWO_PI);
      ctx.fill();

      // Curved stalk
      ctx.strokeStyle = isDead ? '#3d3038' : '#58121f';
      ctx.lineWidth = 6.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(bx, 3);
      ctx.quadraticCurveTo(cx, cy, tx, ty);
      ctx.stroke();
      ctx.strokeStyle = isDead ? '#6f5c68' : '#c94c62';
      ctx.lineWidth = 2.8;
      ctx.stroke();

      // Glowing emerald bio-tip bulb
      if (!isDead) {
        const glow = ctx.createRadialGradient(tx, ty, 1, tx, ty, 16);
        glow.addColorStop(0, `rgba(92, 255, 178, ${(0.85 * pulse).toFixed(3)})`);
        glow.addColorStop(0.5, `rgba(38, 224, 134, ${(0.35 * pulse).toFixed(3)})`);
        glow.addColorStop(1, 'rgba(38, 224, 134, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(tx, ty, 16, 0, TWO_PI);
        ctx.fill();
      }
      ctx.fillStyle = isDead ? '#3e5e4f' : '#4effae';
      ctx.strokeStyle = isDead ? '#1e2e26' : '#0b6e40';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(tx, ty, 5.5 + pulse * 0.9, 0, TWO_PI);
      ctx.fill();
      ctx.stroke();
      if (!isDead) {
        ctx.fillStyle = 'rgba(235, 255, 246, 0.9)';
        ctx.beginPath();
        ctx.arc(tx - 1.8, ty - 1.8, 1.8, 0, TWO_PI);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  drawFleshyEyebrows(ctx, organs, eyeIndices, cx, cy, hw, hh, mood, panic, isDead, sx, sy) {
    const eyes = eyeIndices && eyeIndices.length > 0
      ? eyeIndices.slice(0, 2).map((o) => ({ x: organs[o] + sx, y: organs[o + 1] + sy, r: Math.max(organs[o + 2], 8) }))
      : [
        { x: cx - hw * 0.28, y: cy - hh * 0.14, r: 16 },
        { x: cx + hw * 0.28, y: cy - hh * 0.14, r: 16 },
      ];
    eyes.sort((a, b) => a.x - b.x);
    const furrow = isDead ? -0.16 : clamp(panic * 0.42 - mood * 0.26, -0.34, 0.44);
    const lift = isDead ? 4 : -panic * 5 + mood * 2.5;

    ctx.save();
    for (let i = 0; i < eyes.length; i++) {
      const e = eyes[i];
      const side = i === 0 ? -1 : 1;
      const bw = e.r * 1.48;
      const bh = Math.max(7, e.r * 0.44);
      ctx.save();
      ctx.translate(e.x, e.y - e.r * 1.18 + lift);
      ctx.rotate(side * -furrow);

      // Thick bushy fleshy brow silhouette
      ctx.fillStyle = isDead ? '#3d3038' : '#420a14';
      ctx.beginPath();
      ctx.moveTo(-bw * 0.56, bh * 0.35);
      ctx.quadraticCurveTo(-bw * 0.1, -bh * 1.05, bw * 0.56, bh * 0.1);
      ctx.quadraticCurveTo(bw * 0.12, bh * 0.58, -bw * 0.56, bh * 0.35);
      ctx.closePath();
      ctx.fill();

      // Inner warm highlight ridge
      ctx.strokeStyle = isDead ? '#6e5c66' : '#9c3642';
      ctx.lineWidth = 2.0;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-bw * 0.4, 0);
      ctx.quadraticCurveTo(0, -bh * 0.52, bw * 0.4, -bh * 0.08);
      ctx.stroke();

      ctx.restore();
    }
    ctx.restore();
  }

  drawHalfMoonSpecs(ctx, organs, lo, ro, fallbackCx, fallbackCy, hw, time, isDead = false, sx = 0, sy = 0) {
    let lx, ly, rx, ry, rAvg;
    if (lo >= 0 && ro >= 0) {
      lx = organs[lo] + sx; ly = organs[lo + 1] + sy;
      rx = organs[ro] + sx; ry = organs[ro + 1] + sy;
      if (lx > rx) { const tx = lx, ty = ly; lx = rx; ly = ry; rx = tx; ry = ty; }
      rAvg = (Math.max(organs[lo + 2], 7) + Math.max(organs[ro + 2], 7)) * 0.5;
    } else {
      lx = fallbackCx - hw * 0.28; ly = fallbackCy;
      rx = fallbackCx + hw * 0.28; ry = fallbackCy;
      rAvg = 15;
    }
    const mx = (lx + rx) * 0.5;
    const my = (ly + ry) * 0.5 + rAvg * 0.34;
    const sep = Math.max(Math.hypot(rx - lx, ry - ly), rAvg * 2.1);
    const angle = clamp(Math.atan2(ry - ly, rx - lx), -0.22, 0.22) + (isDead ? 0.07 : 0);
    const lensR = clamp(sep * 0.26, rAvg * 0.82, rAvg * 1.15);
    const offset = sep * 0.5;
    const silver = isDead ? '#9aa2a8' : '#e4eef6';

    const drawHalf = (cx) => {
      ctx.beginPath();
      ctx.moveTo(cx - lensR, -lensR * 0.14);
      ctx.lineTo(cx + lensR, -lensR * 0.14);
      ctx.arc(cx, -lensR * 0.14, lensR, 0, Math.PI, false);
      ctx.closePath();
    };

    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(angle);

    // Shadow
    ctx.save();
    ctx.translate(1.2, 2.5);
    ctx.strokeStyle = 'rgba(18, 4, 8, 0.42)';
    ctx.lineWidth = 3.2;
    drawHalf(-offset); ctx.stroke();
    drawHalf(offset); ctx.stroke();
    ctx.restore();

    // Tinted glass
    for (const cx of [-offset, offset]) {
      drawHalf(cx);
      ctx.fillStyle = isDead ? 'rgba(170, 180, 190, 0.1)' : 'rgba(208, 238, 255, 0.16)';
      ctx.fill();
    }

    // Silver top bar + bridge + half-moon rims
    ctx.strokeStyle = '#3a424c';
    ctx.lineWidth = 3.8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-offset + lensR, -lensR * 0.14);
    ctx.quadraticCurveTo(0, -lensR * 0.42, offset - lensR, -lensR * 0.14);
    ctx.stroke();
    ctx.strokeStyle = silver;
    ctx.lineWidth = 2.0;
    ctx.stroke();

    for (const cx of [-offset, offset]) {
      drawHalf(cx);
      ctx.strokeStyle = '#3a424c';
      ctx.lineWidth = 3.8;
      ctx.stroke();
      ctx.strokeStyle = silver;
      ctx.lineWidth = 2.0;
      ctx.stroke();
    }
    ctx.restore();
  }

  drawBioHorns(ctx, x, y, hw, hh, isDead = false) {
    const spread = clamp(hw * 0.48, 36, 56);
    const h = clamp(hh * 0.34, 26, 38);
    ctx.save();
    ctx.translate(x, y);

    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(side * spread, 8);
      ctx.scale(side, 1);

      // Fleshy dark root socket
      ctx.fillStyle = isDead ? '#40323a' : '#6c1422';
      ctx.beginPath();
      ctx.ellipse(0, 4, 12, 6.5, 0.25, 0, TWO_PI);
      ctx.fill();

      // Stubby curved bone-ivory horn
      const grad = ctx.createLinearGradient(-8, 4, 16, -h);
      if (isDead) {
        grad.addColorStop(0, '#6a5b58');
        grad.addColorStop(0.6, '#968b84');
        grad.addColorStop(1, '#bbb2aa');
      } else {
        grad.addColorStop(0, '#a84e4c');
        grad.addColorStop(0.35, '#dec8b2');
        grad.addColorStop(1, '#fff6e8');
      }
      ctx.fillStyle = grad;
      ctx.strokeStyle = isDead ? '#362c2c' : '#582022';
      ctx.lineWidth = 1.9;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(-10, 4);
      ctx.quadraticCurveTo(-8, -h * 0.65, 16, -h);
      ctx.quadraticCurveTo(10, -h * 0.35, 9, 4);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Subtle growth ridges
      ctx.strokeStyle = 'rgba(110, 62, 52, 0.42)';
      ctx.lineWidth = 1.2;
      for (let r = 0; r < 2; r++) {
        const yy = -4 - r * 7;
        ctx.beginPath();
        ctx.moveTo(-7 + r * 3, yy);
        ctx.quadraticCurveTo(1 + r * 3, yy - 2, 7 + r * 2, yy + 1);
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  drawEyePatch(ctx, organs, targetIdx, cx, cy, hw, hh, isDead = false, sx = 0, sy = 0) {
    const px = targetIdx >= 0 ? organs[targetIdx] + sx : cx - hw * 0.28;
    const py = targetIdx >= 0 ? organs[targetIdx + 1] + sy : cy - hh * 0.12;
    const pr = targetIdx >= 0 ? Math.max(organs[targetIdx + 2], 12) * 1.24 : 21;

    ctx.save();
    // Diagonal dark leather strap stretching across lobe forehead
    const x0 = cx - hw * 0.9;
    const y0 = py - hh * 0.42;
    const x1 = cx + hw * 0.88;
    const y1 = py + hh * 0.08;
    ctx.strokeStyle = 'rgba(12, 4, 6, 0.45)';
    ctx.lineWidth = 9.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x0, y0 + 2.5);
    ctx.lineTo(x1, y1 + 2.5);
    ctx.stroke();

    ctx.strokeStyle = isDead ? '#242026' : '#1e161c';
    ctx.lineWidth = 6.8;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();

    // Domed stitched dark leather patch
    ctx.translate(px, py);
    ctx.rotate(-0.12);
    ctx.fillStyle = 'rgba(12, 2, 4, 0.55)';
    ctx.beginPath();
    ctx.ellipse(1.5, 3, pr * 1.12, pr * 0.96, 0, 0, TWO_PI);
    ctx.fill();

    const grad = ctx.createRadialGradient(-pr * 0.3, -pr * 0.3, pr * 0.1, 0, 0, pr * 1.15);
    grad.addColorStop(0, isDead ? '#48424a' : '#4a323c');
    grad.addColorStop(0.65, '#1d1419');
    grad.addColorStop(1, '#0b0709');
    ctx.fillStyle = grad;
    ctx.strokeStyle = '#090608';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.ellipse(0, 0, pr * 1.12, pr * 0.96, 0, 0, TWO_PI);
    ctx.fill();
    ctx.stroke();

    // Pale whipstitch thread dashes around the rim
    ctx.strokeStyle = isDead ? 'rgba(160, 154, 160, 0.45)' : 'rgba(222, 194, 168, 0.65)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([3.5, 4.0]);
    ctx.beginPath();
    ctx.ellipse(0, 0, pr * 0.88, pr * 0.72, 0, 0, TWO_PI);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  drawBioBowCollar(ctx, x, y, hw, time, isDead = false) {
    const w = clamp(hw * 0.24, 18, 28);
    const h = w * 0.56;
    ctx.save();
    ctx.translate(x, y);

    // Shadow
    ctx.fillStyle = 'rgba(16, 4, 8, 0.44)';
    ctx.beginPath();
    ctx.moveTo(0, 3);
    ctx.lineTo(-w, -h + 3);
    ctx.lineTo(-w, h + 3);
    ctx.closePath();
    ctx.moveTo(0, 3);
    ctx.lineTo(w, -h + 3);
    ctx.lineTo(w, h + 3);
    ctx.closePath();
    ctx.fill();

    // Metallic bow wings
    const grad = ctx.createLinearGradient(0, -h, 0, h);
    if (isDead) {
      grad.addColorStop(0, '#787e86');
      grad.addColorStop(1, '#3b3e44');
    } else {
      grad.addColorStop(0, '#ced8e4');
      grad.addColorStop(0.5, '#6d7a8a');
      grad.addColorStop(1, '#323a44');
    }
    ctx.fillStyle = grad;
    ctx.strokeStyle = '#1b2026';
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-w, -h);
    ctx.quadraticCurveTo(-w * 1.18, 0, -w, h);
    ctx.closePath();
    ctx.moveTo(0, 0);
    ctx.lineTo(w, -h);
    ctx.quadraticCurveTo(w * 1.18, 0, w, h);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Corner rivets
    ctx.fillStyle = isDead ? '#2c2e32' : '#181c22';
    for (const rx of [-w * 0.72, w * 0.72]) {
      for (const ry of [-h * 0.45, h * 0.45]) {
        ctx.beginPath();
        ctx.arc(rx, ry, 1.5, 0, TWO_PI);
        ctx.fill();
      }
    }

    // Center clasp node with tiny warm pulsing bio-gem
    ctx.fillStyle = isDead ? '#4d525a' : '#8a96a4';
    ctx.beginPath();
    ctx.roundRect(-h * 0.46, -h * 0.56, h * 0.92, h * 1.12, 3);
    ctx.fill();
    ctx.stroke();

    const pulse = isDead ? 0.3 : 0.7 + 0.3 * Math.sin(time * 3.8);
    ctx.fillStyle = isDead ? '#48504c' : `rgba(56, 242, 156, ${pulse.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(0, 0, h * 0.22, 0, TWO_PI);
    ctx.fill();
    ctx.restore();
  }

  drawGraftGhosts(ctx, slots, wx, wy, pointerInCanvas, time) {
    if (!slots || slots.length === 0) return;
    ctx.save();
    const pulse = 0.55 + 0.45 * Math.sin(time * 3.8);
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const hovered = pointerInCanvas && Math.abs(wx - s.x) <= LOBE_HW * 0.82 && Math.abs(wy - s.y) <= LOBE_HH * 0.82;
      const hw = LOBE_HW * 0.82;
      const hh = LOBE_HH * 0.82;
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.fillStyle = hovered ? 'rgba(56, 242, 156, 0.22)' : `rgba(56, 242, 156, ${0.06 + 0.05 * pulse})`;
      ctx.strokeStyle = hovered ? 'rgba(130, 255, 196, 0.95)' : `rgba(56, 242, 156, ${0.42 + 0.3 * pulse})`;
      ctx.lineWidth = hovered ? 3 : 2;
      ctx.setLineDash([10, 7]);
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, hw * 2, hh * 2, 34);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);

      // Plus icon inside ghost socket
      const pLen = hovered ? 24 : 18;
      ctx.strokeStyle = hovered ? '#e8fff4' : `rgba(124, 255, 192, ${0.65 + 0.3 * pulse})`;
      ctx.lineWidth = hovered ? 4.2 : 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-pLen, 0); ctx.lineTo(pLen, 0);
      ctx.moveTo(0, -pLen); ctx.lineTo(0, pLen);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  drawSeverHighlight(ctx, lobes, lobeIdx, isLastCube, time) {
    const o = lobeIdx * STRIDE_LOBE;
    const cx = lobes[o];
    const cy = lobes[o + 1];
    const hw = lobes[o + 2] * 0.98;
    const hh = lobes[o + 3] * 0.98;
    const pulse = 0.65 + 0.35 * Math.sin(time * 7.5);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = isLastCube ? 'rgba(255, 180, 56, 0.12)' : 'rgba(255, 42, 68, 0.16)';
    ctx.strokeStyle = isLastCube ? `rgba(255, 200, 72, ${0.7 + 0.3 * pulse})` : `rgba(255, 68, 92, ${0.72 + 0.28 * pulse})`;
    ctx.lineWidth = 3.2;
    ctx.setLineDash([12, 8]);
    ctx.beginPath();
    ctx.roundRect(-hw, -hh, hw * 2, hh * 2, 38);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // Subtle world-space highlight around hovered Inspect target
  drawInspectHighlight(ctx, target, sim, time) {
    if (!target || !sim) return;
    const pulse = 0.68 + 0.32 * Math.sin(time * 5.2);
    ctx.save();
    if (target.type === 'wound') {
      ctx.translate(target.x, target.y);
      ctx.rotate(target.angle);
      const pw = target.halfL * 2 + 12;
      const ph = Math.max(target.r * 1.6, 18);
      ctx.strokeStyle = `rgba(255, 168, 128, ${0.72 * pulse + 0.22})`;
      ctx.fillStyle = 'rgba(255, 86, 98, 0.12)';
      ctx.lineWidth = 2.0;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.roundRect(-pw * 0.5, -ph * 0.5, pw, ph, ph * 0.5);
      ctx.fill();
      ctx.stroke();
    } else if (target.type === 'organ' || target.type === 'cell') {
      const r = Math.max(target.r, 5) + 5 + pulse * 1.5;
      ctx.strokeStyle = target.type === 'cell' && target.kind === CELL_BAC
        ? `rgba(156, 255, 84, ${0.72 + 0.25 * pulse})`
        : `rgba(224, 198, 255, ${0.65 + 0.28 * pulse})`;
      ctx.lineWidth = target.type === 'organ' ? 2.2 : 1.6;
      ctx.beginPath();
      ctx.arc(target.x, target.y, r, 0, TWO_PI);
      ctx.stroke();
    } else if (target.type === 'vessel') {
      const sevCode = Math.round(sim.vessels[target.o + 11] || 0);
      ctx.strokeStyle = sevCode === 1
        ? `rgba(255, 112, 122, ${0.75 * pulse + 0.2})`
        : sevCode === 2
          ? `rgba(255, 212, 92, ${0.75 * pulse + 0.2})`
          : `rgba(224, 198, 255, ${0.52 * pulse + 0.2})`;
      ctx.lineWidth = Math.max(target.r * 2 + 5, 11);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(target.x0, target.y0);
      ctx.lineTo(target.x1, target.y1);
      ctx.stroke();
    } else if (target.type === 'lobe') {
      const o = target.lobeIdx * STRIDE_LOBE;
      if (target.lobeIdx < sim.nLobes) {
        const cx = sim.lobes[o];
        const cy = sim.lobes[o + 1];
        const hw = sim.lobes[o + 2] * 0.96;
        const hh = sim.lobes[o + 3] * 0.96;
        ctx.translate(cx, cy);
        ctx.strokeStyle = `rgba(216, 184, 255, ${0.38 + 0.22 * pulse})`;
        ctx.lineWidth = 2.0;
        ctx.setLineDash([10, 7]);
        ctx.beginPath();
        ctx.roundRect(-hw, -hh, hw * 2, hh * 2, 36);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // Screen-space dark-glass hover inspector card (shown only for TOOL_INSPECT)
  drawInspectTooltip(ctx, target, sim, screenX, screenY) {
    const lobes = sim.lobes;
    const nLobes = sim.nLobes || 0;
    const organs = sim.organs;
    const nOrgans = sim.nOrgans || 0;
    const vessels = sim.vessels;
    const cells = sim.cells;

    let title = '';
    let badge = '';
    let badgeBg = 'rgba(216, 184, 255, 0.18)';
    let badgeFg = '#e9d8ff';
    let borderCol = 'rgba(216, 184, 255, 0.36)';
    let rows = [];
    let footer = '';

    const lobeVitals = (idx) => {
      if (idx < 0 || idx >= nLobes) {
        return { o2: 0, bVol: 0, pressure: 0, tempC: 37.0, health: 0, deathCause: 0 };
      }
      const lo = idx * STRIDE_LOBE;
      return {
        o2: clamp(lobes[lo + 4] || 0, 0, 1),
        bVol: clamp(lobes[lo + 5] || 0, 0, 1),
        pressure: Math.round(lobes[lo + 12] || 0),
        tempC: Number.isFinite(lobes[lo + 13]) && lobes[lo + 13] > 1 ? lobes[lo + 13] : 37.0,
        health: clamp(lobes[lo + 14] ?? 1, 0, 1),
        deathCause: Math.round(lobes[lo + 15] || 0),
      };
    };

    if (target.type === 'wound') {
      const o = target.o;
      const lobeIdx = Math.round(organs[o + 4] || 0);
      const clot = clamp(organs[o + 6] || 0, 0, 1);
      const bleed = clamp(organs[o + 8] || 0, 0, 1);
      title = `WOUND · LOBE #${lobeIdx}`;
      if (clot >= 0.72) {
        badge = 'NEAR SEALED';
        badgeBg = 'rgba(245, 200, 82, 0.22)';
        badgeFg = '#ffe082';
        borderCol = 'rgba(245, 200, 82, 0.42)';
      } else if (clot >= 0.25) {
        badge = 'CLOTTING';
        badgeBg = 'rgba(255, 152, 58, 0.24)';
        badgeFg = '#ffc27a';
        borderCol = 'rgba(255, 152, 58, 0.44)';
      } else {
        badge = 'BLEEDING';
        badgeBg = 'rgba(255, 53, 71, 0.28)';
        badgeFg = '#ff9ea7';
        borderCol = 'rgba(255, 76, 94, 0.5)';
      }
      rows = [
        `CLOT ${Math.round(clot * 100)}%   BLEED ${Math.round(bleed * 100)}%`,
        `ENTRY ${clot < 0.72 ? 'OPEN (infectable)' : 'SEALED'}`,
      ];
      footer = 'Platelets clot via nearest vein · Sear (8) seals';
    } else if (target.type === 'organ') {
      const o = target.o;
      const lobeIdx = Math.round(organs[o + 4] || 0);
      const val0 = organs[o + 6] || 0;
      const val1 = organs[o + 8] || 0;
      const inf = clamp(organs[o + 9] || 0, 0, 1);
      const lv = lobeVitals(lobeIdx);

      if (target.kind === ORG_HEART) {
        const shared = Math.max(1, Math.round(organs[o + 10] || 1));
        const bpm = Math.round(organs[o + 11] || 0);
        title = shared > 1 ? `SHARED HEART ×${shared}` : 'HEART';
        if (bpm <= 0) {
          badge = 'STOPPED';
          badgeBg = 'rgba(255, 53, 71, 0.28)';
          badgeFg = '#ff9ea7';
          borderCol = 'rgba(255, 76, 94, 0.52)';
        } else if (inf > 0.1) {
          badge = 'ENDOCARDITIS';
          badgeBg = 'rgba(182, 238, 42, 0.24)';
          badgeFg = '#d9ff80';
          borderCol = 'rgba(168, 236, 42, 0.48)';
        } else if (bpm >= 115) {
          badge = 'TACHYCARDIA';
          badgeBg = 'rgba(255, 134, 42, 0.24)';
          badgeFg = '#ffbe70';
          borderCol = 'rgba(255, 134, 42, 0.46)';
        } else {
          badge = 'PUMPING';
          badgeBg = 'rgba(56, 242, 156, 0.2)';
          badgeFg = '#6effba';
          borderCol = 'rgba(255, 128, 128, 0.4)';
        }
        rows = [
          `RATE ${bpm} BPM   SYSTOLE ${Math.round(clamp(val1, 0, 1) * 100)}%`,
          `SERVES ${shared} LOBE${shared === 1 ? '' : 'S'}${inf > 0.01 ? `   INF ${Math.round(inf * 100)}%` : ''}`,
        ];
        footer = 'Pumps blood & generates new cells · Defib (7) jolts/revives';
      } else if (target.kind === ORG_LUNG) {
        const pinched = val1 > 0.5;
        title = `LUNG · LOBE #${lobeIdx}`;
        if (lv.deathCause > 0) {
          badge = 'DEAD';
          badgeBg = 'rgba(255, 53, 71, 0.28)';
          badgeFg = '#ff9ea7';
        } else if (pinched) {
          badge = 'PINCHED';
          badgeBg = 'rgba(255, 156, 58, 0.24)';
          badgeFg = '#ffc27a';
        } else {
          badge = 'BREATHING';
          badgeBg = 'rgba(89, 227, 245, 0.2)';
          badgeFg = '#99f1ff';
        }
        borderCol = 'rgba(89, 227, 245, 0.38)';
        rows = [
          `AIRWAY ${pinched ? 'CLOSED' : 'OPEN'}   LOBE O₂ ${Math.round(lv.o2 * 100)}%`,
          `EXCHANGE ${Math.round(clamp(val0, 0, 1) * 100)}%`,
        ];
        footer = 'Breath (3) toggles airway or triggers inhale';
      } else if (target.kind === ORG_EYE) {
        const pupil = clamp(val0, 0, 1);
        const blink = clamp(val1, 0, 1);
        title = `EYE · LOBE #${lobeIdx}`;
        if (lv.deathCause > 0) {
          badge = 'DEAD';
          badgeBg = 'rgba(255, 53, 71, 0.28)';
          badgeFg = '#ff9ea7';
        } else if (pupil > 0.62) {
          badge = 'DILATED';
          badgeBg = 'rgba(255, 168, 66, 0.22)';
          badgeFg = '#ffd08f';
        } else {
          badge = 'TRACKING';
          badgeBg = 'rgba(216, 184, 255, 0.2)';
          badgeFg = '#eadbff';
        }
        rows = [`PUPIL ${Math.round(pupil * 100)}%   BLINK ${Math.round(blink * 100)}%`];
      } else if (target.kind === ORG_MOUTH) {
        const mood = clamp(val0, -1, 1);
        const distress = clamp(organs[o + 7] || 0, 0, 1);
        const openAmt = clamp(val1, 0, 1);
        const styleId = Math.round(organs[o + 10] || 0);
        const lo2 = lv ? clamp(lv.o2 ?? 0.9, 0, 1) : 0.9;
        title = `MOUTH · LOBE #${lobeIdx}`;
        if (lv.deathCause > 0) {
          badge = 'DEAD';
          badgeBg = 'rgba(255, 53, 71, 0.28)';
          badgeFg = '#ff9ea7';
        } else if (distress >= 0.72) {
          badge = 'SCREAMING';
          badgeBg = 'rgba(255, 42, 66, 0.34)';
          badgeFg = '#ffc2c8';
        } else if (distress >= 0.42) {
          badge = 'CRYING';
          badgeBg = 'rgba(96, 198, 255, 0.24)';
          badgeFg = '#bce6ff';
        } else if (lo2 < 0.50) {
          badge = 'GASPING';
          badgeBg = 'rgba(186, 128, 255, 0.24)';
          badgeFg = '#e2caff';
        } else if (distress >= 0.18 || mood < -0.15) {
          badge = 'WINCING';
          badgeBg = 'rgba(255, 134, 42, 0.24)';
          badgeFg = '#ffbe70';
        } else {
          badge = 'CALM';
          badgeBg = 'rgba(56, 242, 156, 0.2)';
          badgeFg = '#6effba';
        }
        rows = [
          `MOOD ${mood.toFixed(2)}   OPEN ${Math.round(openAmt * 100)}%   PAIN ${Math.round(distress * 100)}%   STYLE #${styleId}`,
        ];
      }
    } else if (target.type === 'cell') {
      const o = target.o;
      const o2 = clamp(cells[o + 5] || 0, 0, 1);
      const active = (cells[o + 6] || 0) > 0.5;
      if (target.kind === CELL_BAC) {
        title = 'BACTERIUM';
        badge = 'PATHOGEN';
        badgeBg = 'rgba(136, 255, 60, 0.22)';
        badgeFg = '#b7ff84';
        borderCol = 'rgba(136, 255, 60, 0.48)';
        rows = ['Vessel-bound → nearest live heart'];
        footer = 'Clear with WBCs, Defib (7), or Sear (8)';
      } else if (target.kind === CELL_ERY) {
        title = 'ERYTHROCYTE (RBC)';
        badge = o2 >= 0.45 ? 'OXYGENATED' : 'DEOXYGENATED';
        badgeBg = o2 >= 0.45 ? 'rgba(255, 68, 86, 0.24)' : 'rgba(138, 62, 128, 0.28)';
        badgeFg = o2 >= 0.45 ? '#ff9ea8' : '#e6a8dc';
        rows = [`O₂ ${Math.round(o2 * 100)}%   CO₂ ${Math.round((1 - o2) * 100)}%`];
        footer = 'Carries O₂ / CO₂ in vessel flow';
      } else if (target.kind === CELL_THR) {
        title = 'THROMBOCYTE (PLT)';
        badge = active ? 'CLOTTING' : 'PATROL';
        badgeBg = 'rgba(245, 200, 82, 0.22)';
        badgeFg = '#ffe292';
        borderCol = 'rgba(245, 200, 82, 0.42)';
        rows = [`STATE ${active ? 'Adhered' : 'Circulating'}`];
        footer = 'Seals cuts & dead-lobe bridges';
      } else if (target.kind === CELL_LEU) {
        title = 'LEUKOCYTE (WBC)';
        badge = active ? 'ENGULFING' : 'PATROL';
        badgeBg = active ? 'rgba(136, 255, 60, 0.22)' : 'rgba(220, 210, 240, 0.18)';
        badgeFg = active ? '#b7ff84' : '#f0eaff';
        rows = [`STATE ${active ? 'Phagocytosing' : 'Patrol'}`];
        footer = 'Hunts bacteria along veins';
      }
    } else if (target.type === 'vessel') {
      const o = target.o;
      const o2 = clamp(vessels[o + 5] || 0, 0, 1);
      const inf = clamp(vessels[o + 7] || 0, 0, 1);
      const isBridge = (vessels[o + 8] || 0) > 0.5;
      const segSev = clamp(vessels[o + 9] || 0, 0, 1);
      const flowRate = Math.max(0, vessels[o + 10] || 0);
      const sevCode = Math.round(vessels[o + 11] || 0);
      title = isBridge ? 'BRIDGE VEIN' : 'VEIN';
      if (sevCode === 1) {
        badge = 'SEVERED';
        badgeBg = 'rgba(255, 53, 71, 0.28)';
        badgeFg = '#ff9ea7';
        borderCol = 'rgba(255, 76, 94, 0.5)';
      } else if (sevCode === 2) {
        badge = 'QUARANTINE DAM';
        badgeBg = 'rgba(245, 200, 82, 0.24)';
        badgeFg = '#ffe292';
        borderCol = 'rgba(245, 200, 82, 0.48)';
      } else if (inf > 0.15) {
        badge = 'INFLAMED';
        badgeBg = 'rgba(255, 134, 42, 0.24)';
        badgeFg = '#ffbe70';
      } else if (flowRate < 0.15) {
        badge = 'STALLED';
        badgeBg = 'rgba(148, 72, 224, 0.24)';
        badgeFg = '#d7adff';
      } else {
        badge = 'FLOWING';
        badgeBg = 'rgba(56, 242, 156, 0.2)';
        badgeFg = '#6effba';
      }
      const line1 = `FLOW ${Math.round(flowRate * 100)}%   O₂ ${Math.round(o2 * 100)}%`;
      const line2 = sevCode === 2
        ? `SEAL ${Math.round(segSev * 100)}%   INFLAM ${Math.round(inf * 100)}%`
        : `INFLAM ${Math.round(inf * 100)}%`;
      rows = [line1, line2];
    } else if (target.type === 'lobe') {
      const lobeIdx = target.lobeIdx;
      const lv = lobeVitals(lobeIdx);
      let activeWounds = 0;
      for (let i = 0; i < nOrgans; i++) {
        const oo = i * STRIDE_ORGAN;
        if (Math.round(organs[oo + 3]) === ORG_WOUND && Math.round(organs[oo + 4]) === lobeIdx && organs[oo + 6] < 0.85) {
          activeWounds++;
        }
      }
      title = `LOBE #${lobeIdx}`;
      if (lv.deathCause > 0) {
        badge = `DEAD: ${deathCauseLabel(lv.deathCause)}`;
        badgeBg = 'rgba(255, 53, 71, 0.28)';
        badgeFg = '#ff9ea7';
        borderCol = 'rgba(255, 76, 94, 0.55)';
      } else if (activeWounds > 0 || lv.bVol < 0.55) {
        badge = 'BLEEDING';
        badgeBg = 'rgba(255, 58, 72, 0.24)';
        badgeFg = '#ff8590';
      } else if (lv.tempC > 38.6) {
        badge = 'FEVER';
        badgeBg = 'rgba(255, 134, 42, 0.24)';
        badgeFg = '#ffbe70';
      } else if (lv.tempC < 35.0) {
        badge = 'COLD';
        badgeBg = 'rgba(116, 178, 255, 0.24)';
        badgeFg = '#a6d2ff';
      } else if (lv.o2 < 0.45) {
        badge = 'HYPOXIA';
        badgeBg = 'rgba(148, 72, 224, 0.26)';
        badgeFg = '#d7adff';
      } else {
        badge = 'ALIVE';
        badgeBg = 'rgba(56, 242, 156, 0.2)';
        badgeFg = '#6effba';
      }
      rows = [
        `HP ${Math.round(lv.health * 100)}%   BP ${lv.pressure} mmHg`,
        `VOL ${Math.round(lv.bVol * 100)}%   O₂ ${Math.round(lv.o2 * 100)}%   ${lv.tempC.toFixed(1)}°C`,
      ];
      if (activeWounds > 0) {
        footer = `${activeWounds} open wound${activeWounds === 1 ? '' : 's'}`;
      }
    }

    if (!title) return;

    ctx.save();
    ctx.font = '700 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const titleW = ctx.measureText(title).width;
    ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    const badgeW = Math.min(130, ctx.measureText(badge).width + 12);
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    let rowsW = 0;
    for (let i = 0; i < rows.length; i++) {
      rowsW = Math.max(rowsW, ctx.measureText(rows[i]).width);
    }
    ctx.font = '500 9px ui-sans-serif, system-ui, -apple-system, sans-serif';
    const footerW = footer ? ctx.measureText(footer).width : 0;

    const cardW = Math.ceil(clamp(Math.max(titleW + badgeW + 30, rowsW + 20, footerW + 20, 196), 196, 300));
    const cardH = 34 + rows.length * 16 + (footer ? 16 : 6);

    let tx = screenX + 18;
    let ty = screenY + 18;
    if (tx + cardW > this.vw - 12) tx = screenX - cardW - 16;
    if (ty + cardH > this.vh - 100) ty = screenY - cardH - 16;
    tx = clamp(tx, 12, Math.max(12, this.vw - cardW - 12));
    ty = clamp(ty, 64, Math.max(64, this.vh - cardH - 100));

    ctx.translate(tx, ty);
    ctx.fillStyle = 'rgba(14, 4, 8, 0.91)';
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(0, 0, cardW, cardH, 10);
    ctx.fill();
    ctx.stroke();

    // Header
    ctx.font = '700 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffe9e4';
    ctx.fillText(title, 10, 15);

    ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = badgeBg;
    ctx.beginPath();
    ctx.roundRect(cardW - badgeW - 8, 7, badgeW, 16, 8);
    ctx.fill();
    ctx.fillStyle = badgeFg;
    ctx.fillText(badge, cardW - badgeW - 2, 15.5);

    // Divider
    ctx.fillStyle = 'rgba(255, 200, 190, 0.12)';
    ctx.fillRect(10, 28, cardW - 20, 1);

    // Rows
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#e6d3cf';
    for (let i = 0; i < rows.length; i++) {
      ctx.fillText(rows[i], 10, 42 + i * 16);
    }

    if (footer) {
      ctx.font = '500 9px ui-sans-serif, system-ui, -apple-system, sans-serif';
      ctx.fillStyle = '#b4928d';
      ctx.fillText(footer, 10, 42 + rows.length * 16);
    }

    ctx.restore();
  }

  drawReticle(ctx, x, y, tool, down, time) {
    ctx.save();
    ctx.translate(x, y);
    const press = down ? 0.86 : 1.0;
    ctx.scale(press, press);

    if (tool === TOOL_INSPECT) {
      ctx.strokeStyle = 'rgba(226, 201, 255, 0.88)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, 11, 0, TWO_PI);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(7.8, 7.8);
      ctx.lineTo(15, 15);
      ctx.stroke();
      ctx.fillStyle = 'rgba(236, 220, 255, 0.9)';
      ctx.beginPath();
      ctx.arc(0, 0, 1.8, 0, TWO_PI);
      ctx.fill();
    } else if (tool === TOOL_SCALPEL) {
      ctx.strokeStyle = 'rgba(255, 110, 118, 0.88)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, 13, 0, TWO_PI);
      ctx.stroke();
      ctx.strokeStyle = '#fff0ec';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-18, 0); ctx.lineTo(-7, 0);
      ctx.moveTo(7, 0); ctx.lineTo(18, 0);
      ctx.moveTo(0, -18); ctx.lineTo(0, -7);
      ctx.moveTo(0, 7); ctx.lineTo(0, 18);
      ctx.stroke();
      ctx.rotate(-Math.PI * 0.25);
      ctx.fillStyle = 'rgba(240, 246, 255, 0.9)';
      ctx.beginPath();
      ctx.moveTo(2, -2);
      ctx.lineTo(16, -4);
      ctx.lineTo(19, 1);
      ctx.lineTo(2, 2);
      ctx.closePath();
      ctx.fill();
    } else if (tool === TOOL_BACTERIA) {
      ctx.save();
      ctx.rotate(time * 1.1);
      ctx.strokeStyle = 'rgba(136, 255, 60, 0.85)';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.arc(0, 0, 17, 0, TWO_PI);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#9aff54';
      for (let i = 0; i < 3; i++) {
        const a = time * 2.4 + (i * TWO_PI) / 3;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * 10, Math.sin(a) * 10, 2.2, 0, TWO_PI);
        ctx.fill();
      }
    } else if (tool === TOOL_BREATH) {
      const rr = 15 + Math.sin(time * 4) * 3;
      ctx.strokeStyle = 'rgba(89, 227, 245, 0.9)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, rr, 0, TWO_PI);
      ctx.stroke();
    } else if (tool === TOOL_SURGE) {
      const rr = 14 + Math.sin(time * 8) * 2.5;
      ctx.strokeStyle = 'rgba(245, 200, 82, 0.95)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, rr, 0, TWO_PI);
      ctx.stroke();
    } else if (tool === TOOL_GRAFT) {
      ctx.strokeStyle = 'rgba(56, 242, 156, 0.95)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, TWO_PI);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-7, 0); ctx.lineTo(7, 0);
      ctx.moveTo(0, -7); ctx.lineTo(0, 7);
      ctx.stroke();
    } else if (tool === TOOL_SEVER) {
      ctx.strokeStyle = 'rgba(255, 68, 92, 0.95)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, TWO_PI);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-7, -7); ctx.lineTo(7, 7);
      ctx.moveTo(7, -7); ctx.lineTo(-7, 7);
      ctx.stroke();
    } else if (tool === TOOL_DEFIB) {
      // Electric cyan twin-paddle arc reticle
      const jitter = Math.sin(time * 28) * 1.4;
      ctx.strokeStyle = 'rgba(72, 236, 255, 0.95)';
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, 0, 16, Math.PI * 0.62, Math.PI * 1.38);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 16, -Math.PI * 0.38, Math.PI * 0.38);
      ctx.stroke();

      // Tiny crackling electric arc bridge between paddles
      ctx.strokeStyle = 'rgba(232, 253, 255, 0.95)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-11, 0);
      ctx.lineTo(-4, -3.5 + jitter);
      ctx.lineTo(2, 3.8 - jitter * 0.9);
      ctx.lineTo(11, 0);
      ctx.stroke();

      // Subtle paddle glow bars
      ctx.strokeStyle = 'rgba(42, 212, 255, 0.65)';
      ctx.lineWidth = 4.2;
      ctx.beginPath();
      ctx.moveTo(-16, -6); ctx.lineTo(-16, 6);
      ctx.moveTo(16, -6); ctx.lineTo(16, 6);
      ctx.stroke();
    } else if (tool === TOOL_CAUTERIZE) {
      // Glowing molten orange thermal tip ring
      const pulse = 1 + Math.sin(time * 14) * 0.08;
      const tipGrad = ctx.createRadialGradient(0, 0, 1, 0, 0, 14 * pulse);
      tipGrad.addColorStop(0, 'rgba(255, 244, 176, 0.95)');
      tipGrad.addColorStop(0.35, 'rgba(255, 134, 28, 0.68)');
      tipGrad.addColorStop(1, 'rgba(255, 68, 12, 0)');
      ctx.fillStyle = tipGrad;
      ctx.beginPath();
      ctx.arc(0, 0, 14 * pulse, 0, TWO_PI);
      ctx.fill();

      ctx.strokeStyle = 'rgba(255, 164, 52, 0.95)';
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      ctx.arc(0, 0, 12.5 * pulse, 0, TWO_PI);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 232, 160, 0.9)';
      ctx.lineWidth = 1.4;
      for (let k = 0; k < 4; k++) {
        const a = time * 2.2 + (k * Math.PI) / 2;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * 14.5, Math.sin(a) * 14.5);
        ctx.lineTo(Math.cos(a) * 19.5, Math.sin(a) * 19.5);
        ctx.stroke();
      }
    }

    ctx.restore();
  }
}

// =============================================================================
// App Controller & UI Wiring (guarded for Node unit testing)
// =============================================================================
function bootBrowser() {
  const el = (id) => document.getElementById(id);
  const footerYear = el('footer-year');
  if (footerYear) footerYear.textContent = String(new Date().getFullYear());

  const ui = {
    viewportWrap: el('viewport-wrap'),
    debugPanelEl: el('debug-panel'),
    debugResizer: el('debug-resizer'),
    debugEcsMount: el('debug-ecs-mount'),
    stageWebgpu: el('stage-webgpu'),
    stage: el('stage'),
    brandOrb: el('brand-orb'),
    ekgBox: el('ekg-box'),
    ekgCanvas: el('ekg-canvas'),
    valBpm: el('val-bpm'),
    valBpmLbl: el('val-bpm-lbl'),
    valBp: el('val-bp'),
    valO2: el('val-o2'),
    valBlood: el('val-blood'),
    valTemp: el('val-temp'),
    valHp: el('val-hp'),
    valAlive: el('val-alive'),
    chipBp: el('chip-bp'),
    vitalBlood: el('vital-blood'),
    vitalO2: el('vital-o2'),
    chipTemp: el('chip-temp'),
    chipHp: el('chip-hp'),
    chipAlive: el('chip-alive'),
    meterO2: el('meter-o2'),
    meterBlood: el('meter-blood'),
    cntEry: el('cnt-ery'),
    cntThr: el('cnt-thr'),
    cntLeu: el('cnt-leu'),
    cntBac: el('cnt-bac'),
    cntWnd: el('cnt-wnd'),
    cntEnt: el('cnt-ent'),
    cntFps: el('cnt-fps'),
    xraySlider: el('xray-slider'),
    xrayVal: el('xray-val'),
    btnPlay: el('btn-play'),
    btnSpeed: el('btn-speed'),
    btnReset: el('btn-reset'),
    btnAudio: el('btn-audio'),
    btnZoomOut: el('btn-zoom-out'),
    btnZoomReset: el('btn-zoom-reset'),
    btnZoomIn: el('btn-zoom-in'),
    btnDebug: el('btn-debug'),
    btnFullscreen: el('btn-fullscreen'),
    bottomDock: el('bottom-dock'),
    btnRew: el('btn-rew'),
    scrubSlider: el('scrub-slider'),
    scrubTick: el('scrub-tick'),
    scrubSnaps: el('scrub-snaps'),
    deathBanner: el('death-banner'),
    deathCause: el('death-cause'),
    btnDeathRewind: el('btn-death-rewind'),
    btnDeathRevive: el('btn-death-revive'),
    legend: el('legend'),
    toolHint: el('tool-hint'),
    toast: el('toast'),
    statusOverlay: el('status-overlay'),
    statusSpinner: el('status-spinner'),
    statusTitle: el('status-title'),
    statusBody: el('status-body'),
    statusCmd: el('status-cmd'),
    statusErr: el('status-err'),
  };

  const state = {
    tool: TOOL_INSPECT,
    creatureCount: 4,
    skinOpacity: 0.48,
    playing: true,
    speedIdx: 0,
    speeds: [1, 2, 4],
    cursorX: WORLD_W * 0.5,
    cursorY: WORLD_H * 0.5,
    pointerInCanvas: false,
    pointerDown: false,
    prevCutX: 0,
    prevCutY: 0,
    hasCutStart: false,
    lastApplyX: -9999,
    lastApplyY: -9999,
    lastApplyAt: 0,
    scrubbing: false,
    camX: WORLD_W * 0.5,
    camY: WORLD_H * 0.5,
    camZoom: 1.0,
    targetCamX: WORLD_W * 0.5,
    targetCamY: WORLD_H * 0.5,
    targetCamZoom: 1.0,
    panning: false,
    panStartClientX: 0,
    panStartClientY: 0,
    panStartCamX: 0,
    panStartCamY: 0,
    debugOpen: false,
    debugLayers: { ...DEFAULT_DEBUG_LAYERS },
    lastPointerType: 'mouse',
    pinching: false,
    pinchDist0: 0,
    pinchZoom0: 1.0,
    pinchMidX: 0,
    pinchMidY: 0,
    pinchCamX0: WORLD_W * 0.5,
    pinchCamY0: WORLD_H * 0.5,
  };

  function defaultZoomForViewport(vw, vh) {
    if (vw > 0 && vh > vw) {
      return clamp((vh / vw) * 0.68, 1.0, 1.65);
    }
    return 1.0;
  }

  let toastTimer = 0;
  function showToast(msg, durationMs = 1800) {
    if (!ui.toast) return;
    ui.toast.textContent = msg;
    ui.toast.classList.add('visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      ui.toast.classList.remove('visible');
      toastTimer = 0;
    }, durationMs);
  }

  const renderer = new BloodstreamRenderer(ui.stage);
  const ekg = new EkgScope(ui.ekgCanvas);
  const audio = new BioAudioEngine();
  let webgpu = null;
  let rewindSfxUntil = 0;

  function syncAudioButton() {
    if (!ui.btnAudio) return;
    const muted = audio.isMuted();
    ui.btnAudio.classList.toggle('audio-off', muted);
    ui.btnAudio.setAttribute('aria-pressed', muted ? 'false' : 'true');
    ui.btnAudio.setAttribute('aria-label', muted ? 'Unmute bio-audio SFX' : 'Mute bio-audio SFX');
    ui.btnAudio.title = muted ? 'Unmute bio-audio SFX (M)' : 'Mute bio-audio SFX (M)';
  }

  function syncResize() {
    const w = ui.viewportWrap ? ui.viewportWrap.clientWidth : window.innerWidth;
    const h = ui.viewportWrap ? ui.viewportWrap.clientHeight : window.innerHeight;
    renderer.resize(w, h);
    if (webgpu) {
      webgpu.resize(w, h, Math.min(window.devicePixelRatio || 1, 2));
    }
  }

  function syncZoomButton() {
    if (ui.btnZoomReset) {
      ui.btnZoomReset.textContent = `${state.targetCamZoom.toFixed(1)}x`;
    }
  }

  function resetCamera(instant = false) {
    state.targetCamX = WORLD_W * 0.5;
    state.targetCamY = WORLD_H * 0.5;
    state.targetCamZoom = defaultZoomForViewport(renderer.vw, renderer.vh);
    if (instant) {
      state.camX = state.targetCamX;
      state.camY = state.targetCamY;
      state.camZoom = state.targetCamZoom;
      renderer.setCamera(state.camX, state.camY, state.camZoom);
    }
    syncZoomButton();
  }

  function zoomByFactor(factor, anchorClientX = null, anchorClientY = null) {
    const prevTarget = state.targetCamZoom;
    const nextZoom = clamp(prevTarget * factor, 0.6, 4.5);
    if (anchorClientX !== null && anchorClientY !== null) {
      const rect = ui.stage.getBoundingClientRect();
      const lx = anchorClientX - rect.left;
      const ly = anchorClientY - rect.top;
      const prevEff = renderer.baseScale * state.camZoom;
      const worldX = state.camX + (lx - renderer.vw * 0.5) / prevEff;
      const worldY = state.camY + (ly - renderer.vh * 0.5) / prevEff;
      const nextEff = renderer.baseScale * nextZoom;
      state.targetCamX = clamp(worldX - (lx - renderer.vw * 0.5) / nextEff, -240, WORLD_W + 240);
      state.targetCamY = clamp(worldY - (ly - renderer.vh * 0.5) / nextEff, -180, WORLD_H + 180);
    }
    state.targetCamZoom = nextZoom;
    syncZoomButton();
  }

  let sim = null;

  const debugMount = ui.debugEcsMount || ui.debugPanelEl;
  const ecsBridge = createWasmEcsBridge({
    getExports: () => (sim ? sim.e : null),
    getHandle: () => (sim ? sim.handle : 0n),
    prefix: 'bloodstream_',
    onMutated: () => {
      if (sim) {
        try { sim.pullFrame(); } catch {}
      }
    },
  });
  const debugPanel = debugMount
    ? new EcsDebugPanel(debugMount, {
      ecsBridge,
      onToggleLayer: (layerKey) => {
        if (Object.prototype.hasOwnProperty.call(state.debugLayers, layerKey)) {
          state.debugLayers[layerKey] = !state.debugLayers[layerKey];
        }
      },
      onFocusLobe: (cx, cy) => {
        state.targetCamX = cx;
        state.targetCamY = cy;
        state.targetCamZoom = 2.2;
        syncZoomButton();
      },
      onZoomReset: () => resetCamera(false),
      onToggleScript: (slotId, enabled) => {
        if (!sim) return null;
        sim.scriptSetEnabled(slotId, enabled);
        return sim.scriptReadStatus();
      },
      onApplyScript: (slotId, enabled, source) => {
        if (!sim) return { ok: false, status: null };
        const ok = sim.scriptUpsert(slotId, enabled, source) !== 0;
        const status = sim.scriptReadStatus();
        return { ok, status };
      },
      onReadScriptSource: (slotId) => (sim ? sim.scriptReadSource(slotId) : ''),
      onReadScriptStatus: () => (sim ? sim.scriptReadStatus() : null),
    })
    : null;

  function setDebugOpen(open) {
    state.debugOpen = open;
    document.body.classList.toggle('debug-open', open);
    if (ui.debugPanelEl) {
      ui.debugPanelEl.classList.toggle('open', open);
    }
    if (ui.btnDebug) {
      ui.btnDebug.classList.toggle('debug-on', open);
    }
    if (debugPanel && typeof debugPanel.setTreeActive === 'function') {
      debugPanel.setTreeActive(open);
    }
    syncResize();
  }

  function setFullscreen(on) {
    const active = Boolean(on);
    document.body.classList.toggle('demo-fullscreen', active);
    if (ui.btnFullscreen) {
      ui.btnFullscreen.classList.toggle('is-fs', active);
      ui.btnFullscreen.setAttribute('aria-pressed', active ? 'true' : 'false');
      ui.btnFullscreen.setAttribute('aria-label', active ? 'Exit fullscreen demo' : 'Enter fullscreen demo');
      ui.btnFullscreen.title = active ? 'Exit fullscreen demo (F / Esc)' : 'Toggle fullscreen demo (F)';
    }
    syncResize();
    requestAnimationFrame(() => syncResize());
  }

  if (ui.btnFullscreen) {
    ui.btnFullscreen.addEventListener('click', () => {
      setFullscreen(!document.body.classList.contains('demo-fullscreen'));
    });
  }

  if (ui.debugResizer && ui.debugPanelEl) {
    const resizer = ui.debugResizer;
    let dragActive = false;
    let dragStartY = 0;
    let dragStartH = 280;

    const stopResize = (ev) => {
      if (!dragActive) return;
      dragActive = false;
      resizer.classList.remove('dragging');
      if (ev && typeof resizer.releasePointerCapture === 'function' && resizer.hasPointerCapture(ev.pointerId)) {
        resizer.releasePointerCapture(ev.pointerId);
      }
    };

    resizer.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      dragActive = true;
      dragStartY = ev.clientY;
      dragStartH = ui.debugPanelEl.getBoundingClientRect().height || 280;
      resizer.classList.add('dragging');
      if (typeof resizer.setPointerCapture === 'function') {
        resizer.setPointerCapture(ev.pointerId);
      }
    });
    resizer.addEventListener('pointermove', (ev) => {
      if (!dragActive) return;
      const maxH = Math.max(240, window.innerHeight - 150);
      const nextH = clamp(dragStartH + (dragStartY - ev.clientY), 160, maxH);
      document.documentElement.style.setProperty('--debug-h', `${Math.round(nextH)}px`);
      syncResize();
    });
    resizer.addEventListener('pointerup', stopResize);
    resizer.addEventListener('pointercancel', stopResize);
    resizer.addEventListener('dblclick', () => {
      document.documentElement.style.setProperty('--debug-h', '280px');
      syncResize();
    });
  }

  syncResize();
  resetCamera(true);
  syncAudioButton();
  syncZoomButton();
  window.addEventListener('resize', () => syncResize());
  const resizeObserver = typeof ResizeObserver === 'function' && ui.viewportWrap
    ? new ResizeObserver(() => syncResize())
    : null;
  if (resizeObserver) resizeObserver.observe(ui.viewportWrap);

  function setActiveTool(t) {
    state.tool = t;
    document.querySelectorAll('.btn.tool').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.tool) === t);
    });
    if (ui.toolHint) {
      const hint = TOOL_HINTS[t];
      if (hint) {
        ui.toolHint.textContent = hint.text;
        ui.toolHint.style.setProperty('--hint-accent', hint.accent);
        ui.toolHint.style.setProperty('--hint-border', hint.border);
      }
    }
  }
  setActiveTool(state.tool);

  function syncPresetActive(count) {
    state.creatureCount = count;
  }

  function setCreatureCount(c) {
    syncPresetActive(c);
    if (sim) {
      sim.reset(c);
      ekg.reset();
      sim.pullFrame();
      updateHud(sim, 60);
    }
  }

  function togglePlay(force) {
    state.playing = typeof force === 'boolean' ? force : !state.playing;
    if (ui.btnPlay) {
      ui.btnPlay.textContent = state.playing ? 'Pause' : 'Play';
      ui.btnPlay.classList.toggle('active', !state.playing);
    }
  }

  function doAddCube(wx = -1, wy = -1) {
    if (!sim) return TOOL_RES_NONE;
    const res = sim.addCube(wx, wy);
    if (res === TOOL_RES_OK) {
      sim.pullFrame();
      syncPresetActive(sim.nLobes);
      const tx = wx >= 0 ? wx : renderer._hull.bounds.cx;
      const ty = wy >= 0 ? wy : renderer._hull.bounds.cy;
      renderer.sludge.triggerBurst(tx, ty);
      renderer.fx.addRipple(tx, ty, 'rgba(56, 242, 156, 0.92)', 90, 0.56, 3.0);
      audio.playGraft(tx);
      showToast(`Grafted cube (${sim.nLobes}/${MAX_LOBES})`, 1400);
      updateHud(sim, 60);
    } else if (res === TOOL_RES_BLOCKED) {
      audio.playBlockedSkin(wx >= 0 ? wx : WORLD_W * 0.5);
      showToast(`Cannot graft (max ${MAX_LOBES} fused cubes or invalid slot)`, 1900);
    }
    return res;
  }

  function doRemoveCube(wx = -1, wy = -1) {
    if (!sim) return TOOL_RES_NONE;
    const res = sim.removeCube(wx, wy);
    if (res === TOOL_RES_OK) {
      sim.pullFrame();
      syncPresetActive(sim.nLobes);
      if (wx >= 0 && wy >= 0) {
        renderer.fx.addRipple(wx, wy, 'rgba(255, 68, 92, 0.92)', 86, 0.52, 2.8);
      }
      audio.playSeverCube(wx >= 0 ? wx : WORLD_W * 0.5);
      showToast(`Severed cube (${sim.nLobes} left)`, 1400);
      updateHud(sim, 60);
    } else if (res === TOOL_RES_BLOCKED) {
      if (wx >= 0 && wy >= 0) {
        renderer.fx.addRipple(wx, wy, 'rgba(255, 200, 72, 0.85)', 52, 0.4, 2.4);
      }
      audio.playBlockedSkin(wx >= 0 ? wx : WORLD_W * 0.5);
      showToast('Cannot sever the last remaining cube!', 1900);
    }
    return res;
  }

  function nearestLivingLobeIdx(s, wx, wy) {
    if (!s || !s.lobes) return 0;
    let bestIdx = 0;
    let bestD2 = Infinity;
    const n = s.nLobes || 0;
    for (let i = 0; i < n; i++) {
      const lo = i * STRIDE_LOBE;
      if ((s.lobes[lo + 15] || 0) > 0.5) continue;
      const dx = s.lobes[lo] - wx;
      const dy = s.lobes[lo + 1] - wy;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  function triggerTool(wx, wy, isDrag) {
    if (!sim || state.tool === TOOL_INSPECT) return TOOL_RES_NONE;
    const now = performance.now();
    let res = TOOL_RES_NONE;

    if (state.tool === TOOL_SCALPEL) {
      if (isDrag) {
        if (!state.hasCutStart) {
          state.prevCutX = wx;
          state.prevCutY = wy;
          state.hasCutStart = true;
          return;
        }
        if (Math.hypot(wx - state.prevCutX, wy - state.prevCutY) < 6) return;
        renderer.fx.addSlash(wx, wy);
        renderer.fx.addRipple(wx, wy, 'rgba(255, 76, 86, 0.7)', 28, 0.28, 1.8);
        res = sim.applyCutSegment(state.prevCutX, state.prevCutY, wx, wy);
        if (res === TOOL_RES_OK) {
          audio.playCut(0.85, wx);
        }
        state.prevCutX = wx;
        state.prevCutY = wy;
      } else {
        state.prevCutX = wx;
        state.prevCutY = wy;
        state.hasCutStart = true;
        renderer.fx.addSlash(wx, wy);
        renderer.fx.addRipple(wx, wy, 'rgba(255, 76, 86, 0.85)', 36, 0.34, 2.2);
        res = sim.applyTool(TOOL_SCALPEL, wx, wy);
        if (res === TOOL_RES_OK) {
          audio.playCut(1.0, wx);
        }
      }
    } else if (state.tool === TOOL_BACTERIA) {
      if (isDrag && now - state.lastApplyAt < 90 && Math.hypot(wx - state.lastApplyX, wy - state.lastApplyY) < 18) return;
      res = sim.applyTool(TOOL_BACTERIA, wx, wy) >>> 0;
      if (res === TOOL_RES_BLOCKED) {
        renderer.fx.addRipple(wx, wy, 'rgba(255, 226, 188, 0.82)', 32, 0.34, 2.1);
        audio.playBlockedSkin(wx);
        showToast('Skin intact — slice an open cut first!', 1800);
      } else if (res === TOOL_RES_OK) {
        renderer.fx.addRipple(wx, wy, 'rgba(136, 255, 60, 0.88)', 44, 0.46, 2.2);
        audio.playInfect(wx);
      } else {
        renderer.fx.addRipple(wx, wy, 'rgba(136, 255, 60, 0.45)', 28, 0.32, 1.6);
      }
    } else if (state.tool === TOOL_BREATH) {
      if (isDrag) return;
      res = sim.applyTool(TOOL_BREATH, wx, wy) >>> 0;
      if (res === TOOL_RES_BLOCKED) {
        renderer.fx.addRipple(wx, wy, 'rgba(255, 186, 102, 0.84)', 42, 0.36, 2.2);
        audio.playBlockedSkin(wx);
        showToast('Lung hole sealed — tap the lung hole to open airway!', 1900);
      } else if (res === TOOL_RES_OK) {
        renderer.fx.addRipple(wx, wy, 'rgba(89, 227, 245, 0.88)', 64, 0.56, 2.4);
        audio.playBreath(false, wx);
      } else {
        renderer.fx.addRipple(wx, wy, 'rgba(89, 227, 245, 0.42)', 28, 0.26, 1.5);
      }
    } else if (state.tool === TOOL_SURGE) {
      if (isDrag && now - state.lastApplyAt < 220) return;
      let rx = wx;
      let ry = wy;
      let bestD2 = Infinity;
      for (let i = 0; i < (sim.nOrgans || 0); i++) {
        const oo = i * STRIDE_ORGAN;
        if (Math.round(sim.organs[oo + 3]) !== ORG_HEART) continue;
        const hx = sim.organs[oo];
        const hy = sim.organs[oo + 1];
        const d2 = (hx - wx) * (hx - wx) + (hy - wy) * (hy - wy);
        if (d2 < bestD2) {
          bestD2 = d2;
          rx = hx;
          ry = hy;
        }
      }
      renderer.fx.addRipple(rx, ry, 'rgba(245, 200, 82, 0.92)', 92, 0.6, 3.0);
      res = sim.applyTool(TOOL_SURGE, wx, wy);
      audio.playSurge(rx);
    } else if (state.tool === TOOL_GRAFT) {
      if (isDrag) return;
      const slots = renderer._hull ? renderer._hull.openSlots : [];
      let chosen = null;
      for (let i = 0; i < slots.length; i++) {
        if (Math.abs(wx - slots[i].x) <= LOBE_HW * 0.82 && Math.abs(wy - slots[i].y) <= LOBE_HH * 0.82) {
          chosen = slots[i];
          break;
        }
      }
      if (chosen) res = doAddCube(chosen.x, chosen.y);
      else res = doAddCube(wx, wy);
      return res;
    } else if (state.tool === TOOL_SEVER) {
      if (isDrag) return;
      return doRemoveCube(wx, wy);
    } else if (state.tool === TOOL_DEFIB) {
      if (isDrag) return;
      res = sim.applyTool(TOOL_DEFIB, wx, wy) >>> 0;
      if (res === TOOL_RES_OK) {
        renderer.fx.addLightning(wx, wy);
        audio.playDefib(wx);
      } else if (res === TOOL_RES_BLOCKED) {
        renderer.fx.addRipple(wx, wy, 'rgba(255, 168, 56, 0.85)', 46, 0.38, 2.4);
        audio.playBlockedSkin(wx);
        showToast('Too little blood to revive — surge or rewind!', 2200);
      } else {
        renderer.fx.addRipple(wx, wy, 'rgba(72, 224, 255, 0.42)', 28, 0.24, 1.5);
      }
    } else if (state.tool === TOOL_CAUTERIZE) {
      if (isDrag && now - state.lastApplyAt < 75 && Math.hypot(wx - state.lastApplyX, wy - state.lastApplyY) < 12) return;
      res = sim.applyTool(TOOL_CAUTERIZE, wx, wy) >>> 0;
      if (res === TOOL_RES_OK) {
        renderer.fx.addEmbers(wx, wy);
        audio.playCauterize(wx);
      } else {
        renderer.fx.addRipple(wx, wy, 'rgba(255, 142, 42, 0.38)', 24, 0.22, 1.4);
      }
    }

    state.lastApplyX = wx;
    state.lastApplyY = wy;
    state.lastApplyAt = now;
    sim.pullFrame();
    return res;
  }

  document.querySelectorAll('.btn.tool').forEach((b) => {
    b.addEventListener('click', () => setActiveTool(Number(b.dataset.tool)));
  });

  if (ui.xraySlider) {
    ui.xraySlider.addEventListener('input', () => {
      const pct = Number(ui.xraySlider.value);
      state.skinOpacity = pct / 100;
      if (ui.xrayVal) ui.xrayVal.textContent = `${pct}%`;
    });
  }

  if (ui.btnPlay) ui.btnPlay.addEventListener('click', () => togglePlay());
  if (ui.btnSpeed) {
    ui.btnSpeed.addEventListener('click', () => {
      state.speedIdx = (state.speedIdx + 1) % state.speeds.length;
      ui.btnSpeed.textContent = `${state.speeds[state.speedIdx]}x`;
    });
  }
  if (ui.btnReset) ui.btnReset.addEventListener('click', () => setCreatureCount(sim ? sim.nLobes || state.creatureCount : state.creatureCount));
  if (ui.btnZoomIn) ui.btnZoomIn.addEventListener('click', () => zoomByFactor(1.25));
  if (ui.btnZoomOut) ui.btnZoomOut.addEventListener('click', () => zoomByFactor(0.8));
  if (ui.btnZoomReset) ui.btnZoomReset.addEventListener('click', () => resetCamera(false));
  if (ui.btnDebug) ui.btnDebug.addEventListener('click', () => setDebugOpen(!state.debugOpen));

  if (ui.btnAudio) {
    ui.btnAudio.addEventListener('click', () => {
      audio.unlock();
      audio.setMuted(!audio.isMuted());
      syncAudioButton();
    });
  }
  if (ui.btnRew) {
    ui.btnRew.addEventListener('click', () => {
      if (!sim) return;
      audio.unlock();
      rewindSfxUntil = performance.now() + 260;
      sim.rewindOne();
      sim.pullFrame();
      updateHud(sim, 60);
    });
  }

  if (ui.btnDeathRewind) {
    ui.btnDeathRewind.addEventListener('click', () => {
      if (!sim) return;
      const snaps = Math.max(0, Math.round(sim.telemetry[20] || 0));
      const target = Math.max(0, Math.floor(snaps * 0.55));
      sim.rewindTo(target);
      sim.pullFrame();
      togglePlay(false);
      updateHud(sim, 60);
    });
  }
  if (ui.btnDeathRevive) {
    ui.btnDeathRevive.addEventListener('click', () => {
      if (!sim) return;
      setCreatureCount(sim.nLobes || state.creatureCount);
      togglePlay(true);
    });
  }

  ui.scrubSlider.addEventListener('pointerdown', () => {
    state.scrubbing = true;
    togglePlay(false);
  });
  ui.scrubSlider.addEventListener('input', () => {
    if (!sim) return;
    const idx = Number(ui.scrubSlider.value) >>> 0;
    sim.rewindTo(idx);
    sim.pullFrame();
    updateHud(sim, 60);
  });
  ui.scrubSlider.addEventListener('change', () => {
    state.scrubbing = false;
  });
  const activePointers = new Map();

  function releasePointer(pointerId) {
    activePointers.delete(pointerId);
    if (activePointers.size < 2) {
      state.pinching = false;
    }
    if (activePointers.size === 0) {
      state.scrubbing = false;
      state.pointerDown = false;
      state.panning = false;
      state.hasCutStart = false;
    }
  }

  window.addEventListener('pointerup', (ev) => releasePointer(ev.pointerId));
  window.addEventListener('pointercancel', (ev) => releasePointer(ev.pointerId));

  ui.stage.addEventListener('contextmenu', (ev) => ev.preventDefault());
  ui.stage.addEventListener('wheel', (ev) => {
    if (!ev.ctrlKey && !ev.metaKey && !document.body.classList.contains('demo-fullscreen')) {
      return;
    }
    ev.preventDefault();
    const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
    zoomByFactor(factor, ev.clientX, ev.clientY);
  }, { passive: false });

  ui.stage.addEventListener('pointerenter', (ev) => {
    state.lastPointerType = ev.pointerType || 'mouse';
    state.pointerInCanvas = true;
  });
  ui.stage.addEventListener('pointerleave', (ev) => {
    if (activePointers.has(ev.pointerId) && ev.pointerType === 'touch') return;
    state.pointerInCanvas = false;
    state.pointerDown = false;
    state.panning = false;
    state.hasCutStart = false;
  });
  ui.stage.addEventListener('pointermove', (ev) => {
    state.lastPointerType = ev.pointerType || 'mouse';
    if (activePointers.has(ev.pointerId)) {
      activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    }
    if (state.pinching && activePointers.size >= 2) {
      const pts = Array.from(activePointers.values());
      const dx = pts[1].x - pts[0].x;
      const dy = pts[1].y - pts[0].y;
      const dist = Math.max(Math.hypot(dx, dy), 8);
      const midX = (pts[0].x + pts[1].x) * 0.5;
      const midY = (pts[0].y + pts[1].y) * 0.5;
      const nextZoom = clamp(state.pinchZoom0 * (dist / Math.max(state.pinchDist0, 8)), 0.6, 4.5);
      const eff = Math.max(renderer.baseScale * nextZoom, 0.05);
      const panDx = midX - state.pinchMidX;
      const panDy = midY - state.pinchMidY;
      state.targetCamZoom = nextZoom;
      state.targetCamX = clamp(state.pinchCamX0 - panDx / eff, -240, WORLD_W + 240);
      state.targetCamY = clamp(state.pinchCamY0 - panDy / eff, -180, WORLD_H + 180);
      state.camZoom = state.targetCamZoom;
      state.camX = state.targetCamX;
      state.camY = state.targetCamY;
      renderer.setCamera(state.camX, state.camY, state.camZoom);
      syncZoomButton();
      return;
    }
    if (state.panning) {
      const dx = ev.clientX - state.panStartClientX;
      const dy = ev.clientY - state.panStartClientY;
      const eff = Math.max(renderer.baseScale * state.camZoom, 0.05);
      state.targetCamX = clamp(state.panStartCamX - dx / eff, -240, WORLD_W + 240);
      state.targetCamY = clamp(state.panStartCamY - dy / eff, -180, WORLD_H + 180);
      state.camX = state.targetCamX;
      state.camY = state.targetCamY;
      renderer.setCamera(state.camX, state.camY, state.camZoom);
      return;
    }
    const [wx, wy] = renderer.clientToWorld(ev.clientX, ev.clientY);
    state.cursorX = wx;
    state.cursorY = wy;
    state.pointerInCanvas = true;
    if (sim) sim.setCursor(wx, wy);
    if (state.pointerDown) triggerTool(wx, wy, true);
  });
  ui.stage.addEventListener('pointerdown', (ev) => {
    audio.unlock();
    state.lastPointerType = ev.pointerType || 'mouse';
    if (ev.pointerType === 'touch') {
      activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (activePointers.size === 2) {
        const pts = Array.from(activePointers.values());
        state.pinching = true;
        state.pointerDown = false;
        state.hasCutStart = false;
        state.pinchDist0 = Math.max(Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y), 8);
        state.pinchZoom0 = state.camZoom;
        state.pinchMidX = (pts[0].x + pts[1].x) * 0.5;
        state.pinchMidY = (pts[0].y + pts[1].y) * 0.5;
        state.pinchCamX0 = state.camX;
        state.pinchCamY0 = state.camY;
        return;
      }
      if (activePointers.size > 2) return;
    }
    if (ev.button === 1 || ev.button === 2 || (ev.button === 0 && ev.shiftKey)) {
      ev.preventDefault();
      state.panning = true;
      state.panStartClientX = ev.clientX;
      state.panStartClientY = ev.clientY;
      state.panStartCamX = state.camX;
      state.panStartCamY = state.camY;
      return;
    }
    if (ev.button !== 0 && ev.pointerType !== 'touch') return;
    if (state.tool === TOOL_INSPECT) {
      state.panning = true;
      state.panStartClientX = ev.clientX;
      state.panStartClientY = ev.clientY;
      state.panStartCamX = state.camX;
      state.panStartCamY = state.camY;
      return;
    }
    const [wx, wy] = renderer.clientToWorld(ev.clientX, ev.clientY);
    state.cursorX = wx;
    state.cursorY = wy;
    state.pointerDown = true;
    state.pointerInCanvas = true;
    if (sim) sim.setCursor(wx, wy);
    triggerTool(wx, wy, false);
  });

  window.addEventListener('keydown', (ev) => {
    if (ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'TEXTAREA')) return;
    audio.unlock();
    if (ev.key === 'Escape' && document.body.classList.contains('demo-fullscreen')) {
      setFullscreen(false);
    } else if (ev.key === 'i' || ev.key === 'I' || ev.key === 'Escape') setActiveTool(TOOL_INSPECT);
    else if (ev.key === 'f' || ev.key === 'F') {
      setFullscreen(!document.body.classList.contains('demo-fullscreen'));
    }
    else if (ev.key === '1') setActiveTool(TOOL_SCALPEL);
    else if (ev.key === '2') setActiveTool(TOOL_BACTERIA);
    else if (ev.key === '3') setActiveTool(TOOL_BREATH);
    else if (ev.key === '4') setActiveTool(TOOL_SURGE);
    else if (ev.key === '5') setActiveTool(TOOL_GRAFT);
    else if (ev.key === '6') setActiveTool(TOOL_SEVER);
    else if (ev.key === '7') setActiveTool(TOOL_DEFIB);
    else if (ev.key === '8') setActiveTool(TOOL_CAUTERIZE);
    else if (ev.key === 'd' || ev.key === 'D') {
      setDebugOpen(!state.debugOpen);
    } else if (ev.key === '=' || ev.key === '+') {
      zoomByFactor(1.25);
    } else if (ev.key === '-') {
      zoomByFactor(0.8);
    } else if (ev.key === '0') {
      resetCamera(false);
    } else if (ev.key === 'm' || ev.key === 'M') {
      audio.setMuted(!audio.isMuted());
      syncAudioButton();
    } else if (ev.code === 'Space') {
      ev.preventDefault();
      togglePlay();
    } else if (ev.key === 'r' || ev.key === 'R') {
      if (!sim) return;
      rewindSfxUntil = performance.now() + 260;
      sim.rewindOne();
      sim.pullFrame();
      updateHud(sim, 60);
    }
  });

  let lastHudAt = 0;
  function updateHud(s, fps) {
    const t = s.telemetry;
    const tick = Math.round(t[0] || 0);
    const avgO2 = clamp(t[2] || 0, 0, 1);
    const avgBlood = clamp(t[3] || 0, 0, 1);
    const bpm = Math.round(t[5] || 0);
    const avgBp = Math.round(t[24] || 0);
    const avgTemp = Number.isFinite(t[25]) && t[25] > 1 ? t[25] : 37.0;
    const avgHp = clamp(t[26] ?? 1, 0, 1);
    const aliveLobes = Math.round(t[27] ?? s.nLobes);
    const deadLobes = Math.round(t[28] ?? 0);
    const totalLobes = Math.max(s.nLobes, aliveLobes + deadLobes);
    const orgDeathCause = Math.round(t[29] || 0);
    const isFlatline = orgDeathCause > 0;

    // Summarize all hearts from packed organs for combined BPM + tooltip
    let heartCount = 0;
    let aliveHearts = 0;
    let bpmSum = 0;
    const heartLines = [];
    for (let i = 0; i < (s.nOrgans || 0); i++) {
      const oo = i * STRIDE_ORGAN;
      if (Math.round(s.organs[oo + 3]) !== ORG_HEART) continue;
      heartCount++;
      const hBpm = Math.round(s.organs[oo + 11] || 0);
      const shared = Math.max(1, Math.round(s.organs[oo + 10] || 1));
      const inf = Math.round(clamp(s.organs[oo + 9] || 0, 0, 1) * 100);
      if (hBpm > 0) {
        aliveHearts++;
        bpmSum += hBpm;
      }
      heartLines.push(`H${heartCount}: ${hBpm > 0 ? `${hBpm} BPM` : 'STOP'} (×${shared}${inf > 0 ? `, inf ${inf}%` : ''})`);
    }
    const dispBpm = isFlatline ? 0 : (aliveHearts > 0 ? Math.round(bpmSum / aliveHearts) : bpm);

    ui.valBpm.textContent = String(dispBpm);
    if (ui.valBpmLbl) {
      ui.valBpmLbl.textContent = isFlatline
        ? 'FLAT'
        : (heartCount > 1 ? `AVG · ${aliveHearts}/${heartCount}♥` : 'BPM');
    }
    ui.ekgBox.title = heartLines.length > 0
      ? `Combined EKG (bright) + individual heart leads\n${heartLines.join('\n')}`
      : 'Combined EKG waveform';
    ui.valBpm.classList.toggle('flatline', isFlatline);
    ui.ekgBox.classList.toggle('flatline', isFlatline);
    ui.brandOrb.classList.toggle('flatline', isFlatline);

    // Summarize min / avg / max across all lobes for combined vital tooltips
    let minBp = Infinity, maxBp = -Infinity;
    let minVol = Infinity, maxVol = -Infinity;
    let minO2 = Infinity, maxO2 = -Infinity;
    let minTemp = Infinity, maxTemp = -Infinity;
    let minHp = Infinity, maxHp = -Infinity;
    const nL = s.nLobes || 0;
    for (let i = 0; i < nL; i++) {
      const lo = i * STRIDE_LOBE;
      const o2 = clamp(s.lobes[lo + 4] || 0, 0, 1);
      const bv = clamp(s.lobes[lo + 5] || 0, 0, 1);
      const bp = Math.round(s.lobes[lo + 12] || 0);
      const tc = Number.isFinite(s.lobes[lo + 13]) && s.lobes[lo + 13] > 1 ? s.lobes[lo + 13] : 37.0;
      const hp = clamp(s.lobes[lo + 14] ?? 1, 0, 1);
      if (bp < minBp) minBp = bp;
      if (bp > maxBp) maxBp = bp;
      if (bv < minVol) minVol = bv;
      if (bv > maxVol) maxVol = bv;
      if (o2 < minO2) minO2 = o2;
      if (o2 > maxO2) maxO2 = o2;
      if (tc < minTemp) minTemp = tc;
      if (tc > maxTemp) maxTemp = tc;
      if (hp < minHp) minHp = hp;
      if (hp > maxHp) maxHp = hp;
    }

    ui.valBp.textContent = `${avgBp}`;
    ui.valO2.textContent = `${Math.round(avgO2 * 100)}%`;
    ui.valBlood.textContent = `${Math.round(avgBlood * 100)}%`;
    ui.valTemp.textContent = `${avgTemp.toFixed(1)}°`;
    if (ui.valHp) ui.valHp.textContent = `${Math.round(avgHp * 100)}%`;
    ui.valAlive.textContent = `${aliveLobes}/${totalLobes}`;

    if (nL > 0) {
      if (ui.chipBp) ui.chipBp.title = `BP avg ${avgBp} mmHg (${minBp}–${maxBp} across ${nL} lobes)`;
      if (ui.vitalBlood) ui.vitalBlood.title = `Blood Vol avg ${Math.round(avgBlood * 100)}% (${Math.round(minVol * 100)}–${Math.round(maxVol * 100)}%)`;
      if (ui.vitalO2) ui.vitalO2.title = `O₂ avg ${Math.round(avgO2 * 100)}% (${Math.round(minO2 * 100)}–${Math.round(maxO2 * 100)}%)`;
      if (ui.chipTemp) ui.chipTemp.title = `Temp avg ${avgTemp.toFixed(1)}°C (${minTemp.toFixed(1)}–${maxTemp.toFixed(1)}°C)`;
      if (ui.chipHp) ui.chipHp.title = `Health avg ${Math.round(avgHp * 100)}% (${Math.round(minHp * 100)}–${Math.round(maxHp * 100)}%)`;
      if (ui.chipAlive) ui.chipAlive.title = `Alive lobes: ${aliveLobes}/${totalLobes}${deadLobes > 0 ? ` (${deadLobes} dead)` : ''}`;
    }

    ui.chipTemp.classList.toggle('fever', avgTemp > 38.6 || (nL > 0 && maxTemp > 38.6));
    ui.chipTemp.classList.toggle('cold', avgTemp < 35.0 || (nL > 0 && minTemp < 35.0));
    if (ui.chipHp) {
      ui.chipHp.classList.toggle('dead', isFlatline || avgHp < 0.25);
      ui.chipHp.classList.toggle('warn', !isFlatline && avgHp >= 0.25 && avgHp < 0.72);
    }
    ui.chipAlive.classList.toggle('dead', isFlatline);
    ui.chipAlive.classList.toggle('warn', !isFlatline && deadLobes > 0);

    ui.meterO2.style.width = `${Math.round(avgO2 * 100)}%`;
    ui.meterBlood.style.width = `${Math.round(avgBlood * 100)}%`;

    ui.cntEry.textContent = String(Math.round(t[7] || 0));
    ui.cntThr.textContent = String(Math.round(t[8] || 0));
    ui.cntLeu.textContent = String(Math.round(t[9] || 0));
    ui.cntBac.textContent = String(Math.round(t[10] || 0));
    ui.cntWnd.textContent = String(Math.round(t[11] || 0));
    ui.cntEnt.textContent = String(Math.round(t[14] || 0));
    ui.cntFps.textContent = String(Math.round(fps));

    if (ui.deathBanner) {
      ui.deathBanner.classList.toggle('visible', isFlatline);
      if (isFlatline) {
        ui.deathCause.textContent = deathCauseLabel(orgDeathCause);
      }
    }

    const snaps = Math.max(0, Math.round(t[20] || 0));
    const maxSnaps = Math.max(snaps, Math.round(t[21] || 0));
    const maxIdx = Math.max(0, snaps - 1);
    ui.scrubSlider.max = String(maxIdx);
    if (!state.scrubbing) {
      ui.scrubSlider.value = String(maxIdx);
    }
    ui.scrubTick.textContent = `T${tick}`;
    ui.scrubSnaps.textContent = `${snaps}/${maxSnaps}`;
  }

  function showError(err) {
    ui.statusSpinner.style.display = 'none';
    ui.statusTitle.textContent = 'WASM module unavailable';
    ui.statusBody.textContent = 'Build and serve the bloodstream example first:';
    ui.statusCmd.style.display = 'inline-block';
    ui.statusErr.style.display = 'block';
    ui.statusErr.textContent = err && err.message ? err.message : String(err);
    ui.stage.classList.add('ui-fallback-cursor');
  }

  function showWebGpuUnsupported() {
    ui.statusSpinner.style.display = 'none';
    ui.statusTitle.textContent = 'WebGPU required';
    ui.statusBody.textContent = 'This simulation uses WebGPU (WGSL) shaders. Open it in a WebGPU-enabled browser such as Chrome, Edge, Safari 26+, or Firefox Nightly.';
    ui.statusCmd.style.display = 'none';
    ui.statusErr.style.display = 'none';
    ui.stage.classList.add('ui-fallback-cursor');
  }

  async function boot() {
    try {
      sim = await BloodstreamWasm.load('/bloodstream.wasm');
      sim.open(0x7468656dn, state.creatureCount);
      sim.setCursor(state.cursorX, state.cursorY);
      sim.pullFrame();
      updateHud(sim, 60);

      webgpu = ui.stageWebgpu ? await createWebGpuRenderer(ui.stageWebgpu) : null;
      if (!webgpu) {
        showWebGpuUnsupported();
        return;
      }
      if (ui.stageWebgpu) {
        ui.stageWebgpu.style.display = 'block';
      }
      syncResize();

      ui.statusOverlay.classList.add('hidden');

      let viewportVisible = true;
      if (typeof IntersectionObserver === 'function' && ui.viewportWrap) {
        const io = new IntersectionObserver((entries) => {
          for (const entry of entries) {
            viewportVisible = entry.isIntersecting;
          }
        }, { threshold: 0 });
        io.observe(ui.viewportWrap);
      }

      let lastTime = performance.now();
      let accum = 0;
      let fpsFrames = 0;
      let fpsAccum = 0;
      let fps = 60;
      const FIXED_DT = 1 / 60;

      let lastWasmMs = 0;
      let lastRenderMs = 0;
      function frame(now) {
        const dt = Math.min((now - lastTime) * 0.001, 0.05);
        lastTime = now;

        if (document.hidden || !viewportVisible) {
          requestAnimationFrame(frame);
          return;
        }

        // Smooth camera interpolation
        const camLerp = 1 - Math.exp(-14 * Math.max(dt, 0.001));
        state.camX += (state.targetCamX - state.camX) * camLerp;
        state.camY += (state.targetCamY - state.camY) * camLerp;
        state.camZoom += (state.targetCamZoom - state.camZoom) * camLerp;
        renderer.setCamera(state.camX, state.camY, state.camZoom);

        fpsFrames++;
        fpsAccum += dt;
        if (fpsAccum >= 0.45) {
          fps = fpsFrames / fpsAccum;
          fpsFrames = 0;
          fpsAccum = 0;
        }

        if (sim && state.playing && !state.scrubbing) {
          accum += dt * state.speeds[state.speedIdx];
          let steps = 0;
          while (accum >= FIXED_DT && steps < 8) {
            accum -= FIXED_DT;
            steps++;
          }
          if (steps > 0) {
            const tw0 = performance.now();
            sim.step(steps);
            sim.pullFrame();
            lastWasmMs = performance.now() - tw0;
            ekg.pushFromOrgans(sim.organs, sim.nOrgans, sim.telemetry[6] || 0);
          }
          if (state.pointerDown && (state.tool === TOOL_BACTERIA || state.tool === TOOL_SURGE || state.tool === TOOL_CAUTERIZE)) {
            triggerTool(state.cursorX, state.cursorY, true);
          }
        } else if (sim) {
          renderer.fx.update(0);
        }

        const timeS = now * 0.001;
        renderer.updateAmbient(dt, sim, timeS);
        const rewindingNow = state.scrubbing || now < rewindSfxUntil;
        audio.updateFromEcs(sim.lobes, sim.nLobes, sim.organs, sim.nOrgans, sim.telemetry, dt, rewindingNow);
        const audioCues = sim.drainAudioCues();
        if (audioCues.length > 0) {
          audio.playEcsCues(audioCues, rewindingNow);
        }

        const tr0 = performance.now();
        webgpu.render({
          lobes: sim.lobes,
          nLobes: sim.nLobes,
          vessels: sim.vessels,
          nVessels: sim.nVessels,
          organs: sim.organs,
          nOrgans: sim.nOrgans,
          cells: sim.cells,
          nCells: sim.nCells,
          links: sim.links,
          nLinks: sim.nLinks,
          telemetry: sim.telemetry,
          time: timeS,
          skinOpacity: state.skinOpacity,
          camX: state.camX,
          camY: state.camY,
          camZoom: state.camZoom,
          simRev: sim.frameRev,
        });
        renderer.render(sim, state, timeS);
        lastRenderMs = performance.now() - tr0;
        ekg.draw(sim.telemetry[2] || 0.85, sim.telemetry[4] || 0, (sim.telemetry[29] || 0) > 0);

        if (state.debugOpen && debugPanel) {
          const hovered = state.pointerInCanvas
            ? findNearestEntity(sim, state.cursorX, state.cursorY, 36)
            : null;
          debugPanel.update(sim, {
            wasmStepMs: lastWasmMs,
            renderMs: lastRenderMs,
            fps,
            rendererMode: 'WebGPU',
            layers: state.debugLayers,
            hoveredEntity: hovered,
            camZoom: state.camZoom,
            force: false,
          });
        }

        if (now - lastHudAt > 90) {
          lastHudAt = now;
          updateHud(sim, fps);
        }

        requestAnimationFrame(frame);
      }

      requestAnimationFrame(frame);
    } catch (err) {
      showError(err);
    }
  }

  window.addEventListener('beforeunload', () => {
    if (resizeObserver) {
      try { resizeObserver.disconnect(); } catch {}
    }
    if (debugPanel) {
      try { debugPanel.destroy(); } catch {}
    }
    try { ecsBridge.dispose(); } catch {}
    if (webgpu) {
      try { webgpu.destroy(); } catch {}
    }
    try { audio.dispose(); } catch {}
    if (sim) {
      try { sim.close(); } catch {}
    }
  });

  boot();
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  bootBrowser();
}

export {
  ABI_VERSION,
  WORLD_W,
  WORLD_H,
  LOBE_HW,
  LOBE_HH,
  LOBE_PITCH,
  MAX_LOBES,
  STRIDE_LOBE,
  STRIDE_VESSEL,
  STRIDE_ORGAN,
  STRIDE_CELL,
  STRIDE_LINK,
  TELEMETRY_FLOATS,
  TOOL_INSPECT,
  TOOL_SCALPEL,
  TOOL_BACTERIA,
  TOOL_BREATH,
  TOOL_SURGE,
  TOOL_GRAFT,
  TOOL_SEVER,
  TOOL_DEFIB,
  TOOL_CAUTERIZE,
  DEATH_CAUSES,
  TOOL_HINTS,
  decodeLobeFlags,
  spawnBounceScale,
  buildMarchingSquaresHull,
  HullCache,
  chaikinClosed,
  computeOpenGraftSlots,
  findHoveredLobe,
  findInspectTarget,
  SpraySystem,
  SludgeGraftSystem,
  EkgScope,
  BloodstreamRenderer,
};
