// Bloodstream ("Them") — Zero-dependency HTML5 Canvas 2D renderer + WASM bridge
// Matches examples/bloodstream/sim.blood ABI_VERSION = 2 float strides byte-for-byte.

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
const ORG_MARROW = 3;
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
const TOOL_SCALPEL = 1;
const TOOL_BACTERIA = 2;
const TOOL_BREATH = 3;
const TOOL_SURGE = 4;
const TOOL_GRAFT = 5;
const TOOL_SEVER = 6;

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

function spawnBounceScale(spawnAnim) {
  if (spawnAnim === undefined || spawnAnim >= 0.999) return 1.0;
  const t = clamp(spawnAnim, 0, 1);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return Math.max(0.08, 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2));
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

// Color helpers
function vesselRgb(o2, inflam, flowRate = 1.0) {
  const o = clamp(o2, 0, 1);
  let r = lerp(109, 255, o);
  let g = lerp(30, 47, o);
  let b = lerp(90, 66, o);
  if (inflam > 0.05) {
    const inf = clamp((inflam - 0.05) / 0.85, 0, 1);
    r = lerp(r, 255, inf);
    g = lerp(g, 134, inf);
    b = lerp(b, 28, inf);
  }
  // Downstream/stalled vessels darken toward murky venous maroon
  if (flowRate < 0.15) {
    const stall = clamp(1 - flowRate / 0.15, 0, 1);
    r = lerp(r, 64, stall * 0.78);
    g = lerp(g, 16, stall * 0.82);
    b = lerp(b, 32, stall * 0.74);
  }
  return [r | 0, g | 0, b | 0];
}

function cellEryRgb(o2) {
  const o = clamp(o2, 0, 1);
  return [
    lerp(116, 255, o) | 0,
    lerp(30, 46, o) | 0,
    lerp(94, 64, o) | 0,
  ];
}

// Exact quadratic Bézier sub-curve [t0..t1] via midpoint interpolation
function splitQuadSub(x0, y0, cx, cy, x1, y1, t0, t1) {
  const evalPt = (t) => {
    const mt = 1 - t;
    return [
      mt * mt * x0 + 2 * mt * t * cx + t * t * x1,
      mt * mt * y0 + 2 * mt * t * cy + t * t * y1,
    ];
  };
  const p0 = evalPt(t0);
  const p1 = evalPt(t1);
  const pm = evalPt((t0 + t1) * 0.5);
  return {
    x0: p0[0],
    y0: p0[1],
    cpx: 2 * pm[0] - 0.5 * (p0[0] + p1[0]),
    cpy: 2 * pm[1] - 0.5 * (p0[1] + p1[1]),
    x1: p1[0],
    y1: p1[1],
  };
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

  static async load(url = './bloodstream.wasm') {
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
    return rTel;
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
  }
}

// =============================================================================
// Background procedural capillary roots, ambient spores & dripping blood beads
// =============================================================================
function buildCapillaryRoots(seed = 0x7a129e) {
  const rng = mulberry32(seed);
  const roots = [];
  const mainCount = 34;
  for (let i = 0; i < mainCount; i++) {
    const baseAngle = (i / mainCount) * TWO_PI + (rng() - 0.5) * 0.22;
    const len = 340 + rng() * 480;
    const pts = [];
    const segs = 11;
    let x = WORLD_W * 0.5 + Math.cos(baseAngle) * 58;
    let y = WORLD_H * 0.5 + Math.sin(baseAngle) * 40;
    let ang = baseAngle;
    pts.push([x, y]);
    for (let s = 1; s <= segs; s++) {
      ang += (rng() - 0.5) * 0.44;
      const step = len / segs;
      x += Math.cos(ang) * step * 1.22;
      y += Math.sin(ang) * step * 0.94;
      pts.push([x, y]);
    }
    const branches = [];
    const branchCount = 1 + ((rng() * 2) | 0);
    for (let b = 0; b < branchCount; b++) {
      const bIdx = 2 + ((rng() * 6) | 0);
      if (bIdx < pts.length - 1) {
        const sub = [];
        let [bx, by] = pts[bIdx];
        let bang = baseAngle + (rng() < 0.5 ? -1 : 1) * (0.42 + rng() * 0.58);
        sub.push([bx, by]);
        const subSegs = 4 + ((rng() * 3) | 0);
        for (let s = 1; s <= subSegs; s++) {
          bang += (rng() - 0.5) * 0.52;
          bx += Math.cos(bang) * (38 + rng() * 32);
          by += Math.sin(bang) * (30 + rng() * 26);
          sub.push([bx, by]);
        }
        branches.push(sub);
      }
    }
    roots.push({
      pts,
      branches,
      width: 1.0 + rng() * 2.4,
      warmth: 0.35 + rng() * 0.65,
      speed: 0.22 + rng() * 0.52,
      phase: rng() * TWO_PI,
    });
  }
  return roots;
}

function buildSpores(count = 88, seed = 0x51a0f3) {
  const rng = mulberry32(seed);
  const out = [];
  for (let i = 0; i < count; i++) {
    const isBokeh = rng() < 0.28;
    out.push({
      x: rng() * WORLD_W,
      y: rng() * WORLD_H,
      r: isBokeh ? 5.5 + rng() * 11.5 : 0.7 + rng() * 2.2,
      vx: (rng() - 0.5) * (isBokeh ? 5 : 9),
      vy: isBokeh ? -1.5 - rng() * 4.5 : -3 - rng() * 10,
      phase: rng() * TWO_PI,
      warm: rng() < 0.78,
      bokeh: isBokeh,
      alpha: isBokeh ? 0.045 + rng() * 0.09 : 0.16 + rng() * 0.36,
    });
  }
  return out;
}

function buildSubsurfaceCapillaries(seed = 0x3b81f2) {
  const rng = mulberry32(seed);
  const veins = [];
  const anchors = [
    [0.06, 0.22, 0.18], [0.05, 0.55, -0.08], [0.09, 0.80, -0.35],
    [0.94, 0.24, Math.PI - 0.18], [0.95, 0.58, Math.PI + 0.1], [0.91, 0.82, Math.PI + 0.35],
    [0.24, 0.05, 1.35], [0.76, 0.06, 1.8], [0.22, 0.94, -1.3], [0.78, 0.93, -1.8],
    [0.48, 0.07, 1.58], [0.52, 0.92, -1.55],
  ];
  for (let i = 0; i < anchors.length; i++) {
    let [ux, uy, ang] = anchors[i];
    const pts = [[ux, uy]];
    const segs = 5;
    for (let s = 0; s < segs; s++) {
      ang += (rng() - 0.5) * 0.72;
      ux += Math.cos(ang) * (0.036 + rng() * 0.025);
      uy += Math.sin(ang) * (0.036 + rng() * 0.025);
      pts.push([ux, uy]);
    }
    const fork = [];
    const fIdx = 2 + ((rng() * 2) | 0);
    if (fIdx < pts.length) {
      let [fx, fy] = pts[fIdx];
      let fang = ang + (rng() < 0.5 ? -1 : 1) * (0.55 + rng() * 0.5);
      fork.push([fx, fy]);
      for (let s = 0; s < 3; s++) {
        fang += (rng() - 0.5) * 0.6;
        fx += Math.cos(fang) * (0.028 + rng() * 0.02);
        fy += Math.sin(fang) * (0.028 + rng() * 0.02);
        fork.push([fx, fy]);
      }
    }
    veins.push({
      pts,
      fork,
      violet: rng() < 0.42,
      width: 0.7 + rng() * 0.9,
      alpha: 0.16 + rng() * 0.16,
    });
  }
  return veins;
}

function buildSkinPores(count = 18, seed = 0x99341d) {
  const rng = mulberry32(seed);
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push({
      ox: (rng() - 0.5) * 1.55,
      oy: (rng() - 0.5) * 1.45,
      r: 0.03 + rng() * 0.05,
      alpha: 0.06 + rng() * 0.08,
    });
  }
  return out;
}

// Persistent ambient blood drips falling from bottom contours of the lowest lobes
class DripSystem {
  constructor() {
    this.rng = mulberry32(0x41b00d);
    this.drops = [];
    this.spawnTimer = 0.25;
  }

  update(dt, lobes, nLobes, hull) {
    this.spawnTimer -= dt;
    const lowest = hull && hull.lowestLobes && hull.lowestLobes.length ? hull.lowestLobes : null;
    if (nLobes > 0 && this.spawnTimer <= 0 && this.drops.length < 18) {
      let bx = 640;
      let by = 560;
      if (lowest) {
        const pick = lowest[(this.rng() * lowest.length) | 0];
        bx = pick.cx + (this.rng() - 0.5) * pick.hw * 1.42;
        by = sampleHullBottomY(hull.outerLoop, bx, pick.cy + pick.hh);
      } else {
        const bounds = hull.bounds;
        const spanW = Math.max(bounds.maxX - bounds.minX, 60);
        bx = bounds.minX + spanW * (0.14 + this.rng() * 0.72);
        by = sampleHullBottomY(hull.outerLoop, bx, bounds.maxY);
      }
      this.drops.push({
        x: bx,
        y: by,
        startY: by - 2,
        r: 2.8 + this.rng() * 3.4,
        hang: 1.15 + this.rng() * 1.9,
        age: 0,
        vy: 0,
        detached: false,
        alpha: 0.96,
      });
      this.spawnTimer = 0.42 + this.rng() * 0.75;
    }

    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      d.age += dt;
      if (!d.detached) {
        if (d.age >= d.hang) {
          d.detached = true;
          d.vy = 18;
        }
      } else {
        d.vy += 320 * dt;
        d.y += d.vy * dt;
        d.alpha -= dt * 0.52;
        if (d.y > WORLD_H + 50 || d.alpha <= 0.02) {
          this.drops.splice(i, 1);
        }
      }
    }
  }

  draw(ctx) {
    for (let i = 0; i < this.drops.length; i++) {
      const d = this.drops[i];
      const grow = d.detached ? 1 : smoothstep(0, d.hang * 0.85, d.age);
      const r = d.r * (0.45 + 0.65 * grow);
      const stretch = d.detached
        ? clamp(1 + d.vy * 0.0022, 1.15, 2.2)
        : 1 + smoothstep(d.hang * 0.5, d.hang, d.age) * 0.65;
      const dropY = d.detached ? d.y : d.startY + grow * r * 1.9;

      ctx.save();
      ctx.globalAlpha = clamp(d.alpha, 0, 1);

      if (!d.detached) {
        const neckW = Math.max(1.2, r * (0.75 - 0.52 * smoothstep(d.hang * 0.45, d.hang, d.age)));
        ctx.fillStyle = '#8e0b1b';
        ctx.beginPath();
        ctx.moveTo(d.x - neckW * 1.5, d.startY - 3);
        ctx.quadraticCurveTo(d.x - neckW * 0.5, (d.startY + dropY) * 0.5, d.x - r * 0.45, dropY - r * 0.35);
        ctx.lineTo(d.x + r * 0.45, dropY - r * 0.35);
        ctx.quadraticCurveTo(d.x + neckW * 0.5, (d.startY + dropY) * 0.5, d.x + neckW * 1.5, d.startY - 3);
        ctx.closePath();
        ctx.fill();
      }

      const grad = ctx.createRadialGradient(d.x - r * 0.28, dropY - r * 0.28, r * 0.1, d.x, dropY, r * 1.3);
      grad.addColorStop(0, '#ff7b82');
      grad.addColorStop(0.28, '#e3192d');
      grad.addColorStop(0.75, '#860816');
      grad.addColorStop(1, '#3d0208');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(d.x, dropY - r * stretch * 1.28);
      ctx.bezierCurveTo(
        d.x + r * 0.85, dropY - r * 0.35,
        d.x + r * 1.05, dropY + r * 0.82,
        d.x, dropY + r * 1.02
      );
      ctx.bezierCurveTo(
        d.x - r * 1.05, dropY + r * 0.82,
        d.x - r * 0.85, dropY - r * 0.35,
        d.x, dropY - r * stretch * 1.28
      );
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 224, 220, 0.82)';
      ctx.beginPath();
      ctx.ellipse(d.x - r * 0.32, dropY + r * 0.08, r * 0.18, r * 0.32, -0.35, 0, TWO_PI);
      ctx.fill();
      ctx.restore();
    }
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
        if (vessels[o + 11] <= 0.5) continue; // not severed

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
// Interactive tool trail & shockwave FX
// =============================================================================
class FxSystem {
  constructor() {
    this.slashTrail = [];
    this.ripples = [];
  }

  addSlash(x, y) {
    this.slashTrail.push({ x, y, life: 0.34, maxLife: 0.34 });
    if (this.slashTrail.length > 48) this.slashTrail.shift();
  }

  addRipple(x, y, color, maxR = 64, life = 0.52, width = 2.6) {
    this.ripples.push({ x, y, r: 6, maxR, color, life, maxLife: life, width });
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
// EKG Oscilloscope (with flatline crimson override when dead)
// =============================================================================
class EkgScope {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.size = 160;
    this.samples = new Float32Array(this.size);
    this.head = 0;
  }

  push(val) {
    this.samples[this.head] = clamp(val, -1.6, 1.8);
    this.head = (this.head + 1) % this.size;
  }

  reset() {
    this.samples.fill(0);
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
    const amp = h * 0.34;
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

  // Extract lobe specs once (scaled by elastic spawn_anim bounce curve)
  const specs = new Array(nLobes);
  for (let i = 0; i < nLobes; i++) {
    const o = i * STRIDE_LOBE;
    const sc = spawnBounceScale(lobes[o + 17]);
    const hw = Math.max(12, lobes[o + 2] * sc + 3);
    const hh = Math.max(12, lobes[o + 3] * sc + 3);
    specs[i] = {
      idx: i,
      cx: lobes[o],
      cy: lobes[o + 1],
      hw,
      hh,
      rawHw: lobes[o + 2],
      rawHh: lobes[o + 3],
      r: Math.min(hw, hh) * 0.42,
      sc,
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
        const d = roundedBoxSdf(wx, wy, s.cx, s.cy, s.hw, s.hh, s.r);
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
      key += `|${Math.round(lobes[o])},${Math.round(lobes[o + 1])},${Math.round(lobes[o + 2])},${Math.round(lobes[o + 3])}`;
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

function traceHullLoops(ctx, contours) {
  ctx.beginPath();
  for (let c = 0; c < contours.length; c++) {
    const pts = contours[c];
    if (pts.length < 3) continue;
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i][0], pts[i][1]);
    }
    ctx.closePath();
  }
}

function fillHull(ctx, hull) {
  if (hull.path) ctx.fill(hull.path);
  else {
    traceHullLoops(ctx, hull.contours);
    ctx.fill();
  }
}

function strokeHull(ctx, hull) {
  if (hull.path) ctx.stroke(hull.path);
  else {
    traceHullLoops(ctx, hull.contours);
    ctx.stroke();
  }
}

function clipHull(ctx, hull) {
  if (hull.path) ctx.clip(hull.path);
  else {
    traceHullLoops(ctx, hull.contours);
    ctx.clip();
  }
}

function sampleHullBottomY(pts, x, fallbackY) {
  if (!pts || pts.length < 3) return fallbackY;
  let bestY = -Infinity;
  let found = false;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (Math.abs(p[0] - x) < 22 && p[1] > bestY) {
      bestY = p[1];
      found = true;
    }
  }
  return found ? bestY : fallbackY;
}

// =============================================================================
// Layer Renderers
// =============================================================================
class BloodstreamRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.roots = buildCapillaryRoots();
    this.spores = buildSpores();
    this.pores = buildSkinPores();
    this.subCapillaries = buildSubsurfaceCapillaries();
    this.hullCache = new HullCache();
    this.drips = new DripSystem();
    this.spray = new SpraySystem();
    this.fx = new FxSystem();

    this.vw = 1280;
    this.vh = 800;
    this.dpr = 1;
    this.scale = 1;
    this.offsetX = 0;
    this.offsetY = 0;

    this._hull = null;
    this._vesselCache = [];
    this._eyeGroups = new Map();
    this._singleEyes = [];
    this._wounds = [];
    this._mouths = [];
  }

  resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.vw = Math.max(window.innerWidth, 1);
    this.vh = Math.max(window.innerHeight, 1);
    this.canvas.width = Math.round(this.vw * this.dpr);
    this.canvas.height = Math.round(this.vh * this.dpr);
    this.canvas.style.width = `${this.vw}px`;
    this.canvas.style.height = `${this.vh}px`;

    const usableW = this.vw * 0.96;
    const usableH = Math.max(this.vh - 110, this.vh * 0.78);
    this.scale = Math.min(usableW / WORLD_W, usableH / WORLD_H);
    this.offsetX = (this.vw - WORLD_W * this.scale) * 0.5;
    this.offsetY = (this.vh - WORLD_H * this.scale) * 0.5 - 4;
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
    for (let i = 0; i < this.spores.length; i++) {
      const s = this.spores[i];
      s.x += (s.vx + Math.sin(s.phase + time * 0.5) * 4) * dt;
      s.y += s.vy * dt;
      if (s.y < -15) { s.y = WORLD_H + 15; s.x = Math.random() * WORLD_W; }
      if (s.x < -15) s.x = WORLD_W + 15;
      if (s.x > WORLD_W + 15) s.x = -15;
    }
    const hull = this._hull || this.hullCache.get(sim.lobes, sim.nLobes);
    this.drips.update(dt, sim.lobes, sim.nLobes, hull);
    this.spray.emitFromSevered(dt, sim.vessels, sim.nVessels, sim.lobes, sim.nLobes, time);
    this.fx.update(dt);
  }

  render(sim, state, time) {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    const avgO2 = sim.telemetry[2] ?? 0.85;
    const avgInflam = sim.telemetry[4] ?? 0;

    // LAYER 0: Deep crimson-black abyss across FULL viewport
    this.drawAbyss(ctx, this.vw, this.vh, time, avgInflam);

    ctx.save();
    ctx.translate(this.offsetX, this.offsetY);
    ctx.scale(this.scale, this.scale);

    // Cached marching-squares hull for arbitrary connected shapes
    const hull = this.hullCache.get(sim.lobes, sim.nLobes);
    this._hull = hull;
    const bounds = hull.bounds;

    this.drawCapillaryRoots(ctx, time, avgInflam);
    this.drawSpores(ctx, time);
    this.drawCreatureHalo(ctx, bounds, time, avgO2, avgInflam);

    // LAYER 1: External glossy right-side nerve cables anchored to rightmost lobes
    this.drawExternalTendrils(ctx, hull, bounds, time);

    // Hanging wet crimson drips along bottom contour of lowest lobes
    this.drawStaticHangingDrips(ctx, hull, time);
    this.drips.draw(ctx);

    // LAYER 2: Unified arbitrary-shape organic meat silhouette
    this.drawFleshBase(ctx, hull, bounds);

    // LAYER 3: Internal anatomy clipped neatly inside unified marching-squares contour
    ctx.save();
    clipHull(ctx, hull);
    this.drawVessels(ctx, sim.vessels, sim.nVessels, time);
    this.drawInternalOrgans(ctx, sim.organs, sim.nOrgans, sim.lobes, sim.nLobes, time);
    this.drawLinks(ctx, sim.links, sim.nLinks, time);
    this.drawCells(ctx, sim.cells, sim.nCells, time);
    ctx.restore();

    // LAYER 4: Glossy translucent skin + thermal/hypoxia/shock/necrosis + cross-fold seams
    this.drawSkinOverlay(ctx, sim.lobes, sim.nLobes, hull, state.skinOpacity, time);

    // Rising amber heat-shimmer rings & spawn graft blooms outside the clip
    this.drawLobeAuras(ctx, sim.lobes, sim.nLobes, time);

    // LAYER 5: Surface features (wounds, mouths, eyes, unified gold glasses)
    this.drawSurfaceOrgans(ctx, sim.organs, sim.nOrgans, sim.lobes, sim.nLobes, time);

    // Pressure-driven arterial spray arcs/droplets flying from severed vessels
    this.spray.draw(ctx);

    // Subtle "● Them" badge near bottom-left of creature
    this.drawThemBadge(ctx, bounds, time);

    // Interactive graft ghosts / sever surgical outline
    if (state.tool === TOOL_GRAFT) {
      this.drawGraftGhosts(ctx, hull.openSlots, state.cursorX, state.cursorY, state.pointerInCanvas, time);
    } else if (state.tool === TOOL_SEVER && state.pointerInCanvas) {
      const hIdx = findHoveredLobe(sim.lobes, sim.nLobes, state.cursorX, state.cursorY);
      if (hIdx >= 0) {
        this.drawSeverHighlight(ctx, sim.lobes, hIdx, sim.nLobes <= 1, time);
      }
    }

    // LAYER 6: Interactive FX, hover inspector tooltip & active cursor reticle
    this.fx.draw(ctx);
    if (state.pointerInCanvas && !state.scrubbing) {
      const hIdx = findHoveredLobe(sim.lobes, sim.nLobes, state.cursorX, state.cursorY);
      if (hIdx >= 0) {
        this.drawLobeInspector(ctx, sim.lobes, hIdx, sim.organs, sim.nOrgans, state.cursorX, state.cursorY);
      }
      this.drawReticle(ctx, state.cursorX, state.cursorY, state.tool, state.pointerDown, time);
    }

    ctx.restore();
    ctx.restore();
  }

  drawAbyss(ctx, w, h, time, avgInflam) {
    const cx = w * 0.5;
    const cy = h * 0.48;
    const maxR = Math.hypot(w, h) * 0.64;
    const pulse = Math.sin(time * 1.15) * 0.035;
    const grad = ctx.createRadialGradient(cx, cy, maxR * 0.02, cx, cy, maxR);
    if (avgInflam > 0.2) {
      grad.addColorStop(0, `rgba(${46 + (avgInflam * 28) | 0}, 8, 6, 1)`);
    } else {
      grad.addColorStop(0, '#1a0503');
    }
    grad.addColorStop(0.28 + pulse * 0.4, '#110302');
    grad.addColorStop(0.62, '#090101');
    grad.addColorStop(1, '#050101');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  drawCapillaryRoots(ctx, time, avgInflam) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const drawGradientBranch = (pts, width, alpha, warmth) => {
      if (pts.length < 2) return;
      const start = pts[0];
      const end = pts[pts.length - 1];
      const grad = ctx.createLinearGradient(start[0], start[1], end[0], end[1]);
      grad.addColorStop(0, `rgba(92, 16, 10, ${alpha * 0.55})`);
      grad.addColorStop(0.45, `rgba(196, 48, 24, ${alpha * 0.85})`);
      const tg = Math.round(lerp(96, 134, warmth));
      const tb = Math.round(lerp(36, 56, warmth));
      grad.addColorStop(0.86, `rgba(255, ${tg}, ${tb}, ${alpha * 1.15})`);
      grad.addColorStop(1, 'rgba(255, 166, 86, 0)');

      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i][0] + pts[i + 1][0]) * 0.5;
        const my = (pts[i][1] + pts[i + 1][1]) * 0.5;
        ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
      }
      ctx.lineTo(end[0], end[1]);
      ctx.lineWidth = width;
      ctx.strokeStyle = grad;
      ctx.stroke();
    };

    for (let i = 0; i < this.roots.length; i++) {
      const r = this.roots[i];
      const breathe = 0.58 + 0.42 * Math.sin(time * r.speed + r.phase);
      const a = (0.14 + 0.1 * breathe) * (1 + Math.min(avgInflam, 0.7) * 0.38);

      drawGradientBranch(r.pts, r.width * 2.8, a * 0.24, r.warmth);
      drawGradientBranch(r.pts, r.width, a, r.warmth);
      for (let b = 0; b < r.branches.length; b++) {
        drawGradientBranch(r.branches[b], r.width * 0.55, a * 0.85, Math.min(1, r.warmth + 0.18));
      }

      const pt = ((time * r.speed * 0.24 + r.phase / TWO_PI) % 1 + 1) % 1;
      const idxF = pt * (r.pts.length - 1);
      const i0 = Math.floor(idxF);
      const i1 = Math.min(i0 + 1, r.pts.length - 1);
      const f = idxF - i0;
      const px = lerp(r.pts[i0][0], r.pts[i1][0], f);
      const py = lerp(r.pts[i0][1], r.pts[i1][1], f);
      const fade = Math.sin(pt * Math.PI);
      if (fade > 0.08) {
        const gr = 12 + fade * 8;
        const g = ctx.createRadialGradient(px, py, 0, px, py, gr);
        g.addColorStop(0, `rgba(255, 192, 108, ${fade * 0.34})`);
        g.addColorStop(0.5, `rgba(255, 116, 42, ${fade * 0.14})`);
        g.addColorStop(1, 'rgba(255, 72, 24, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, gr, 0, TWO_PI);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  drawSpores(ctx, time) {
    ctx.save();
    for (let i = 0; i < this.spores.length; i++) {
      const s = this.spores[i];
      const twinkle = 0.58 + 0.42 * Math.sin(time * 1.9 + s.phase);
      const a = s.alpha * twinkle;
      if (s.bokeh) {
        const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.r);
        if (s.warm) {
          g.addColorStop(0, `rgba(255, 178, 92, ${a})`);
          g.addColorStop(0.55, `rgba(255, 116, 42, ${a * 0.48})`);
          g.addColorStop(1, 'rgba(255, 80, 24, 0)');
        } else {
          g.addColorStop(0, `rgba(255, 98, 72, ${a})`);
          g.addColorStop(1, 'rgba(180, 28, 22, 0)');
        }
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, TWO_PI);
        ctx.fill();
      } else {
        ctx.fillStyle = s.warm
          ? `rgba(255, 168, 92, ${a})`
          : `rgba(255, 92, 86, ${a})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, TWO_PI);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  drawCreatureHalo(ctx, b, time, avgO2, avgInflam) {
    const rx = Math.max((b.maxX - b.minX) * 0.85, 200);
    const ry = Math.max((b.maxY - b.minY) * 0.85, 180);
    const r = Math.max(rx, ry);
    const pulse = 1 + Math.sin(time * 2.1) * 0.025;
    const g = ctx.createRadialGradient(b.cx, b.cy, r * 0.14, b.cx, b.cy, r * pulse);
    const rr = avgInflam > 0.2 ? 255 : 212;
    const gg = avgInflam > 0.2 ? 96 : Math.round(lerp(28, 52, avgO2));
    const bb = Math.round(lerp(72, 34, avgO2));
    g.addColorStop(0, `rgba(${rr}, ${gg}, ${bb}, 0.24)`);
    g.addColorStop(0.55, 'rgba(118, 16, 14, 0.12)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(b.cx, b.cy, r * pulse, 0, TWO_PI);
    ctx.fill();
  }

  drawExternalTendrils(ctx, hull, bounds, time) {
    const anchors = hull.rightmostLobes;
    if (!anchors || anchors.length === 0) return;

    const bezierPt = (c, t) => {
      const mt = 1 - t;
      const sway = Math.sin(time * 1.1 + c.phase) * 9 * t;
      const x = mt * mt * mt * c.sx + 3 * mt * mt * t * c.c1x + 3 * mt * t * t * c.c2x + t * t * t * c.ex;
      const y = mt * mt * mt * c.sy + 3 * mt * mt * t * c.c1y + 3 * mt * t * t * c.c2y + t * t * t * c.ey + sway;
      return [x, y];
    };

    ctx.save();
    ctx.lineCap = 'round';

    const maxCables = Math.min(anchors.length, 4);
    for (let i = 0; i < maxCables; i++) {
      const lobe = anchors[i];
      const sx = lobe.cx + lobe.hw * 0.88;
      const sy = lobe.cy + ((i % 2 === 0 ? -1 : 1) * 14);
      const reach = clamp(WORLD_W - sx - 16, 120, 340);
      const c = {
        sx,
        sy,
        c1x: sx + reach * 0.32,
        c1y: sy + (i % 2 === 0 ? -52 : 28),
        c2x: sx + reach * 0.68,
        c2y: sy + (i % 2 === 0 ? 18 : 68),
        ex: Math.min(WORLD_W - 8, sx + reach),
        ey: sy + (i % 2 === 0 ? 34 : 92),
        w: clamp(8.8 - i * 0.9, 5.4, 9.2),
        speed: 0.36 + (i % 3) * 0.08,
        phase: i * 1.9,
      };
      const ey = c.ey + Math.sin(time * 1.1 + c.phase) * 9;

      ctx.strokeStyle = 'rgba(18, 68, 44, 0.28)';
      ctx.lineWidth = c.w + 8;
      ctx.beginPath();
      ctx.moveTo(c.sx, c.sy);
      ctx.bezierCurveTo(c.c1x, c.c1y, c.c2x, c.c2y, c.ex, ey);
      ctx.stroke();

      ctx.strokeStyle = '#120305';
      ctx.lineWidth = c.w + 2.4;
      ctx.beginPath();
      ctx.moveTo(c.sx, c.sy);
      ctx.bezierCurveTo(c.c1x, c.c1y, c.c2x, c.c2y, c.ex, ey);
      ctx.stroke();

      ctx.strokeStyle = '#29080c';
      ctx.lineWidth = c.w * 0.7;
      ctx.beginPath();
      ctx.moveTo(c.sx, c.sy);
      ctx.bezierCurveTo(c.c1x, c.c1y, c.c2x, c.c2y, c.ex, ey);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 198, 184, 0.22)';
      ctx.lineWidth = Math.max(1.2, c.w * 0.17);
      ctx.beginPath();
      ctx.moveTo(c.sx, c.sy - c.w * 0.2);
      ctx.bezierCurveTo(c.c1x, c.c1y - c.w * 0.2, c.c2x, c.c2y - c.w * 0.18, c.ex, ey - c.w * 0.14);
      ctx.stroke();

      for (let p = 0; p < 2; p++) {
        const t = ((time * c.speed + p * 0.5 + c.phase * 0.17) % 1 + 1) % 1;
        const [px, py] = bezierPt(c, t);
        const fade = Math.sin(t * Math.PI);
        const pr = 9 + fade * 9;
        const g = ctx.createRadialGradient(px, py, 0, px, py, pr);
        g.addColorStop(0, `rgba(210, 255, 228, ${0.96 * fade})`);
        g.addColorStop(0.28, `rgba(42, 255, 148, ${0.86 * fade})`);
        g.addColorStop(0.65, `rgba(12, 182, 92, ${0.32 * fade})`);
        g.addColorStop(1, 'rgba(0, 120, 64, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, pr, 0, TWO_PI);
        ctx.fill();

        const [tx, ty] = bezierPt(c, Math.max(0, t - 0.06));
        ctx.strokeStyle = `rgba(88, 255, 170, ${0.82 * fade})`;
        ctx.lineWidth = c.w * 0.34;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(px, py);
        ctx.stroke();
      }
    }

    // 2 fine dark hair-like filaments sweeping off the top edge
    const hairs = [
      {
        sx: bounds.cx - 34, sy: bounds.minY + 12,
        c1x: bounds.cx - 62, c1y: bounds.minY - 78,
        c2x: bounds.cx - 12, c2y: bounds.minY - 128,
        ex: bounds.cx - 58, ey: Math.max(12, bounds.minY - 172),
        w: 2.1, phase: 0.5,
      },
      {
        sx: bounds.cx + 26, sy: bounds.minY + 12,
        c1x: bounds.cx + 42, c1y: bounds.minY - 82,
        c2x: bounds.cx + 126, c2y: bounds.minY - 118,
        ex: bounds.cx + 188, ey: Math.max(14, bounds.minY - 96),
        w: 1.7, phase: 2.6,
      },
    ];
    for (let i = 0; i < hairs.length; i++) {
      const h = hairs[i];
      const sw = Math.sin(time * 1.35 + h.phase) * 11;
      ctx.strokeStyle = 'rgba(26, 6, 8, 0.88)';
      ctx.lineWidth = h.w;
      ctx.beginPath();
      ctx.moveTo(h.sx, h.sy);
      ctx.bezierCurveTo(h.c1x + sw * 0.4, h.c1y, h.c2x + sw * 0.7, h.c2y, h.ex + sw, h.ey);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 168, 148, 0.2)';
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(h.sx - 0.6, h.sy);
      ctx.bezierCurveTo(h.c1x + sw * 0.4 - 0.6, h.c1y, h.c2x + sw * 0.7 - 0.6, h.c2y, h.ex + sw - 0.6, h.ey);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawStaticHangingDrips(ctx, hull, time) {
    const lowest = hull.lowestLobes;
    if (!lowest || lowest.length === 0) return;
    ctx.save();
    for (let li = 0; li < lowest.length; li++) {
      const lobe = lowest[li];
      const anchors = [-0.46, 0.08, 0.48];
      for (let k = 0; k < anchors.length; k++) {
        if ((li + k) % 2 === 1 && lowest.length > 2) continue;
        const x = lobe.cx + anchors[k] * lobe.hw;
        const topY = sampleHullBottomY(hull.outerLoop, x, lobe.cy + lobe.hh) - 6;
        const len = 18 + ((li * 7 + k * 5) % 16);
        const r = 4.6 + ((li + k * 3) % 3) * 1.1;
        const phase = li * 1.7 + k * 2.3;
        const droop = len + Math.sin(time * 1.65 + phase) * 3.8;
        const tipY = topY + droop;

        const grad = ctx.createLinearGradient(x, topY, x, tipY + r);
        grad.addColorStop(0, '#5a0c0e');
        grad.addColorStop(0.5, '#9d141a');
        grad.addColorStop(0.84, '#d92826');
        grad.addColorStop(1, '#580609');
        ctx.fillStyle = grad;

        ctx.beginPath();
        ctx.moveTo(x - r * 1.9, topY);
        ctx.bezierCurveTo(x - r * 0.65, topY + droop * 0.28, x - r * 0.34, tipY - r * 1.15, x - r * 0.92, tipY - r * 0.12);
        ctx.bezierCurveTo(x - r * 1.12, tipY + r * 0.85, x + r * 1.12, tipY + r * 0.85, x + r * 0.92, tipY - r * 0.12);
        ctx.bezierCurveTo(x + r * 0.34, tipY - r * 1.15, x + r * 0.65, topY + droop * 0.28, x + r * 1.9, topY);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = 'rgba(255, 224, 212, 0.72)';
        ctx.beginPath();
        ctx.ellipse(x - r * 0.32, tipY - r * 0.05, r * 0.17, r * 0.36, -0.22, 0, TWO_PI);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  drawFleshBase(ctx, hull, bounds) {
    if (!hull.outerLoop || hull.outerLoop.length < 3) return;
    ctx.save();

    // Grounded drop shadow
    ctx.save();
    ctx.translate(0, 18);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.68)';
    fillHull(ctx, hull);
    ctx.restore();

    // Outer oxblood wall
    ctx.fillStyle = '#2d0607';
    ctx.strokeStyle = '#1e0304';
    ctx.lineWidth = 4;
    fillHull(ctx, hull);
    strokeHull(ctx, hull);

    // Deep velvety crimson interior cavity
    const maxDim = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) * 0.72;
    const grad = ctx.createRadialGradient(
      bounds.cx - maxDim * 0.16, bounds.cy - maxDim * 0.2, maxDim * 0.08,
      bounds.cx, bounds.cy, maxDim * 1.18
    );
    grad.addColorStop(0, '#5b0f0f');
    grad.addColorStop(0.55, '#320709');
    grad.addColorStop(1, '#1a0305');
    ctx.fillStyle = grad;
    fillHull(ctx, hull);

    ctx.restore();
  }

  // Seamless 4-pass vascular network + clean split lumens & torn cuffs for severed veins
  drawVessels(ctx, vessels, nVessels, time) {
    if (nVessels <= 0) return;

    const segs = this._vesselCache;
    segs.length = 0;

    for (let i = 0; i < nVessels; i++) {
      const o = i * STRIDE_VESSEL;
      const x0 = vessels[o];
      const y0 = vessels[o + 1];
      const x1 = vessels[o + 2];
      const y1 = vessels[o + 3];
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      if (len < 1) continue;

      const baseR = Math.max(vessels[o + 4], 1.4);
      const o2 = vessels[o + 5];
      const flowPulse = vessels[o + 6];
      const inflam = vessels[o + 7];
      const isBridge = vessels[o + 8] > 0.5;
      const woundSev = vessels[o + 9];
      const flowRate = Number.isFinite(vessels[o + 10]) ? clamp(vessels[o + 10], 0, 2) : 1;
      const severed = vessels[o + 11] > 0.5;

      const nx = -dy / len;
      const ny = dx / len;
      const h = hashPair(x0, y0, x1, y1);
      const bend = (h - 0.5) * Math.min(len * 0.22, 20) + Math.sin(time * 2.1 + h * TWO_PI) * 1.3;
      const cpx = (x0 + x1) * 0.5 + nx * bend;
      const cpy = (y0 + y1) * 0.5 + ny * bend;

      const swell = 1 + (inflam > 0.05 ? Math.min(inflam, 1.35) * 0.42 : 0) + (flowRate > 0.15 ? flowPulse * 0.07 : 0);
      const r = Math.max(1.2, baseR * 0.78 * swell);
      const [cr, cg, cb] = vesselRgb(o2, inflam, flowRate);

      const parts = severed
        ? [
          splitQuadSub(x0, y0, cpx, cpy, x1, y1, 0, 0.42),
          splitQuadSub(x0, y0, cpx, cpy, x1, y1, 0.58, 1.0),
        ]
        : [{ x0, y0, cpx, cpy, x1, y1 }];

      segs.push({
        x0, y0, cpx, cpy, x1, y1, nx, ny,
        r, cr, cg, cb, inflam, isBridge, flowPulse, woundSev, flowRate, severed, h, parts,
      });
    }

    if (segs.length === 0) return;

    const strokeParts = (parts, ox = 0, oy = 0) => {
      for (let p = 0; p < parts.length; p++) {
        const q = parts[p];
        ctx.beginPath();
        ctx.moveTo(q.x0 + ox, q.y0 + oy);
        ctx.quadraticCurveTo(q.cpx + ox, q.cpy + oy, q.x1 + ox, q.y1 + oy);
        ctx.stroke();
      }
    };

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // PASS 1: Soft recess shadow & inflammation halo
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      ctx.strokeStyle = 'rgba(18, 2, 4, 0.42)';
      ctx.lineWidth = s.r * 3.05;
      strokeParts(s.parts, 0, 1.8);

      if (s.inflam > 0.05) {
        const infA = clamp((s.inflam - 0.05) * 0.55, 0, 0.56);
        ctx.strokeStyle = `rgba(255, 118, 28, ${infA})`;
        ctx.lineWidth = s.r * 3.5;
        strokeParts(s.parts);
      }

      if (s.isBridge) {
        ctx.strokeStyle = 'rgba(255, 174, 116, 0.16)';
        ctx.lineWidth = s.r * 2.55;
        strokeParts(s.parts);
      }
    }

    // PASS 2: Outer vessel muscular walls
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      ctx.strokeStyle = s.flowRate < 0.15 ? '#23080e' : (s.inflam > 0.35 ? '#59160e' : '#3d0a12');
      ctx.lineWidth = s.r * 2.15;
      strokeParts(s.parts);
    }

    // PASS 3: Inner blood lumens (split cleanly at t=0.42..0.58 when severed!)
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      ctx.strokeStyle = `rgba(${s.cr}, ${s.cg}, ${s.cb}, ${s.flowRate < 0.15 ? 0.72 : 0.84})`;
      ctx.lineWidth = s.r * 1.42;
      strokeParts(s.parts);
    }
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (s.flowRate < 0.15) continue;
      const hiR = Math.min(255, s.cr + 52);
      const hiG = Math.min(255, s.cg + 42);
      const hiB = Math.min(255, s.cb + 42);
      ctx.strokeStyle = `rgba(${hiR}, ${hiG}, ${hiB}, 0.34)`;
      ctx.lineWidth = Math.max(0.85, s.r * 0.62);
      strokeParts(s.parts);
    }

    // PASS 4: Wet sheen, moving systolic pulse waves (stopped when stalled/severed), torn cuffs
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      ctx.strokeStyle = 'rgba(255, 224, 218, 0.22)';
      ctx.lineWidth = Math.max(0.6, s.r * 0.22);
      strokeParts(s.parts, s.nx * s.r * 0.28, s.ny * s.r * 0.28);

      if (s.severed) {
        // Dark torn open vessel cuffs at t=0.42 and t=0.58
        const endA = s.parts[0];
        const endB = s.parts[1];
        for (const [ex, ey] of [[endA.x1, endA.y1], [endB.x0, endB.y0]]) {
          ctx.fillStyle = '#140307';
          ctx.beginPath();
          ctx.arc(ex, ey, Math.max(2.6, s.r * 1.18), 0, TWO_PI);
          ctx.fill();
          ctx.strokeStyle = 'rgba(255, 68, 76, 0.8)';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(ex, ey, Math.max(2.2, s.r * 0.92), 0, TWO_PI);
          ctx.stroke();
        }
      } else if (s.flowRate >= 0.15) {
        // Delicate traveling systolic pulse wave
        const pt = ((time * (0.65 * s.flowRate + s.flowPulse * 0.38) + s.h) % 1 + 1) % 1;
        const mt = 1 - pt;
        const px = mt * mt * s.x0 + 2 * mt * pt * s.cpx + pt * pt * s.x1;
        const py = mt * mt * s.y0 + 2 * mt * pt * s.cpy + pt * pt * s.y1;
        const pFade = Math.sin(pt * Math.PI);
        if (pFade > 0.14) {
          const pr = Math.max(2.6, s.r * 1.15);
          const pg = ctx.createRadialGradient(px, py, 0, px, py, pr);
          pg.addColorStop(0, `rgba(255, 238, 224, ${pFade * (0.36 + s.flowPulse * 0.22)})`);
          pg.addColorStop(0.5, `rgba(${Math.min(255, s.cr + 48)}, ${Math.min(255, s.cg + 40)}, ${Math.min(255, s.cb + 34)}, ${pFade * 0.24})`);
          pg.addColorStop(1, `rgba(${s.cr}, ${s.cg}, ${s.cb}, 0)`);
          ctx.fillStyle = pg;
          ctx.beginPath();
          ctx.arc(px, py, pr, 0, TWO_PI);
          ctx.fill();
        }
      }

      if (s.woundSev > 0.08 && !s.severed) {
        const mx = 0.25 * s.x0 + 0.5 * s.cpx + 0.25 * s.x1;
        const my = 0.25 * s.y0 + 0.5 * s.cpy + 0.25 * s.y1;
        const wr = s.r * (1.1 + s.woundSev * 1.0);
        const wg = ctx.createRadialGradient(mx, my, 0, mx, my, wr);
        wg.addColorStop(0, `rgba(255, 42, 54, ${clamp(s.woundSev * 0.78, 0, 0.85)})`);
        wg.addColorStop(1, 'rgba(180, 0, 16, 0)');
        ctx.fillStyle = wg;
        ctx.beginPath();
        ctx.arc(mx, my, wr, 0, TWO_PI);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  _lobeIsDead(lobes, nLobes, lobeIdx) {
    return lobeIdx >= 0 && lobeIdx < nLobes && Math.round(lobes[lobeIdx * STRIDE_LOBE + 15] || 0) > 0;
  }

  drawInternalOrgans(ctx, organs, nOrgans, lobes, nLobes, time) {
    for (let i = 0; i < nOrgans; i++) {
      const o = i * STRIDE_ORGAN;
      const kind = Math.round(organs[o + 3]);
      const lobeIdx = Math.round(organs[o + 4]);
      const isDead = this._lobeIsDead(lobes, nLobes, lobeIdx);
      if (kind === ORG_HEART) {
        this.drawHeart(ctx, organs, o, time, isDead);
      } else if (kind === ORG_LUNG) {
        this.drawLung(ctx, organs, o, time, isDead);
      } else if (kind === ORG_MARROW) {
        this.drawMarrow(ctx, organs, o, time, isDead);
      }
    }
  }

  drawHeart(ctx, organs, o, time, isDead = false) {
    const x = organs[o];
    const y = organs[o + 1];
    const r = Math.max(organs[o + 2], 8);
    const phase = organs[o + 5];
    const contract = isDead ? 0 : clamp(organs[o + 8], 0, 1);
    const inflam = isDead ? 0 : clamp(organs[o + 9], 0, 1.5);

    const scaleX = isDead ? 0.96 : (1 - contract * 0.14 + Math.sin(phase) * 0.025);
    const scaleY = isDead ? 0.96 : (1 - contract * 0.1);

    ctx.save();
    ctx.translate(x, y);

    if (!isDead) {
      const glowR = r * (1.55 + (1 - contract) * 0.25 + contract * 0.45);
      const hg = ctx.createRadialGradient(0, 0, r * 0.2, 0, 0, glowR);
      hg.addColorStop(0, `rgba(255, 62, 82, ${0.28 + contract * 0.26})`);
      hg.addColorStop(0.55, `rgba(255, 42, 62, ${0.08 + inflam * 0.14})`);
      hg.addColorStop(1, 'rgba(200, 0, 30, 0)');
      ctx.fillStyle = hg;
      ctx.beginPath();
      ctx.arc(0, 0, glowR, 0, TWO_PI);
      ctx.fill();
    }

    ctx.scale(scaleX, scaleY);
    ctx.rotate(isDead ? -0.14 : (-0.14 + Math.sin(time * 1.6 + phase) * 0.03));

    ctx.fillStyle = isDead ? '#3d2830' : '#a0132a';
    ctx.beginPath();
    ctx.roundRect(-r * 0.34, -r * 1.08, r * 0.28, r * 0.56, r * 0.12);
    ctx.fill();
    ctx.fillStyle = isDead ? '#31232c' : '#6c1646';
    ctx.beginPath();
    ctx.roundRect(r * 0.06, -r * 1.02, r * 0.26, r * 0.52, r * 0.12);
    ctx.fill();

    const bodyGrad = ctx.createRadialGradient(-r * 0.28, -r * 0.28, r * 0.12, 0, r * 0.1, r * 1.25);
    if (isDead) {
      bodyGrad.addColorStop(0, '#6e525b');
      bodyGrad.addColorStop(0.38, '#4a333b');
      bodyGrad.addColorStop(0.8, '#2d1e25');
      bodyGrad.addColorStop(1, '#1a1116');
    } else {
      bodyGrad.addColorStop(0, '#ff8e98');
      bodyGrad.addColorStop(0.28, '#e8253e');
      bodyGrad.addColorStop(0.7, '#990d22');
      bodyGrad.addColorStop(1, '#4c0512');
    }
    ctx.fillStyle = bodyGrad;
    ctx.beginPath();
    ctx.moveTo(0, r * 0.96);
    ctx.bezierCurveTo(r * 0.95, r * 0.42, r * 1.12, -r * 0.52, r * 0.52, -r * 0.72);
    ctx.bezierCurveTo(r * 0.22, -r * 0.82, r * 0.05, -r * 0.54, 0, -r * 0.42);
    ctx.bezierCurveTo(-r * 0.05, -r * 0.54, -r * 0.22, -r * 0.82, -r * 0.52, -r * 0.72);
    ctx.bezierCurveTo(-r * 1.12, -r * 0.52, -r * 0.95, r * 0.42, 0, r * 0.96);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = isDead ? 'rgba(20, 12, 16, 0.85)' : 'rgba(48, 4, 12, 0.72)';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.strokeStyle = isDead ? 'rgba(24, 14, 18, 0.6)' : 'rgba(72, 6, 18, 0.55)';
    ctx.lineWidth = Math.max(1.2, r * 0.06);
    ctx.beginPath();
    ctx.moveTo(-r * 0.06, -r * 0.36);
    ctx.quadraticCurveTo(r * 0.16, r * 0.12, -r * 0.04, r * 0.76);
    ctx.stroke();

    if (!isDead) {
      ctx.fillStyle = 'rgba(255, 224, 220, 0.56)';
      ctx.beginPath();
      ctx.ellipse(-r * 0.38, -r * 0.28, r * 0.2, r * 0.32, -0.5, 0, TWO_PI);
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 210, 208, 0.28)';
      ctx.beginPath();
      ctx.ellipse(r * 0.36, -r * 0.24, r * 0.14, r * 0.24, 0.45, 0, TWO_PI);
      ctx.fill();
    }

    ctx.restore();
  }

  drawLung(ctx, organs, o, time, isDead = false) {
    const x = organs[o];
    const y = organs[o + 1];
    const r = Math.max(organs[o + 2], 8);
    const phase = organs[o + 5];
    const dilation = isDead ? 0 : clamp(organs[o + 6], 0, 1.3);
    const pinched = organs[o + 8] > 0.5;

    ctx.save();
    ctx.translate(x, y);

    if (!isDead) {
      if (!pinched) {
        const mistA = 0.08 + dilation * 0.14;
        const mg = ctx.createRadialGradient(0, 0, r * 0.35, 0, 0, r * (1.2 + dilation * 0.45));
        mg.addColorStop(0, `rgba(110, 228, 250, ${mistA})`);
        mg.addColorStop(1, 'rgba(89, 227, 245, 0)');
        ctx.fillStyle = mg;
        ctx.beginPath();
        ctx.arc(0, 0, r * (1.2 + dilation * 0.45), 0, TWO_PI);
        ctx.fill();
      } else {
        ctx.strokeStyle = 'rgba(89, 227, 245, 0.52)';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.18, 0, TWO_PI);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    const rimGrad = ctx.createRadialGradient(-r * 0.2, -r * 0.2, r * 0.2, 0, 0, r * 1.05);
    if (isDead) {
      rimGrad.addColorStop(0, '#5a4a52');
      rimGrad.addColorStop(0.68, '#362b32');
      rimGrad.addColorStop(1, '#1a1318');
    } else {
      rimGrad.addColorStop(0, '#c84b5c');
      rimGrad.addColorStop(0.68, '#7a192a');
      rimGrad.addColorStop(1, '#360711');
    }
    ctx.fillStyle = rimGrad;
    ctx.beginPath();
    ctx.ellipse(0, 0, r * (isDead ? 0.86 : 0.94 + dilation * 0.12), r * (isDead ? 0.78 : 0.86 + dilation * 0.1), 0, 0, TWO_PI);
    ctx.fill();

    const holeScale = isDead ? 0.28 : (pinched ? 0.24 : 0.46 + dilation * 0.3);
    const hrX = r * holeScale * 1.04;
    const hrY = r * holeScale * (pinched || isDead ? 0.42 : 0.9);
    const holeGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.max(hrX, hrY) * 1.2);
    holeGrad.addColorStop(0, '#090105');
    holeGrad.addColorStop(0.7, isDead ? '#1c161b' : '#22060f');
    holeGrad.addColorStop(1, isDead ? '#362a31' : '#58111f');
    ctx.fillStyle = holeGrad;
    ctx.beginPath();
    ctx.ellipse(0, 0, hrX, hrY, 0, 0, TWO_PI);
    ctx.fill();

    if (!pinched && !isDead) {
      for (let k = 1; k <= 3; k++) {
        const f = 1 - k * 0.2;
        ctx.strokeStyle = `rgba(170, 92, 108, ${0.22 + 0.08 * Math.sin(phase + k)})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.ellipse(0, 0, hrX * f, hrY * f, 0, 0, TWO_PI);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(182, 240, 255, 0.36)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(0, 0, r * (0.88 + dilation * 0.08), -Math.PI * 0.78, -Math.PI * 0.18);
      ctx.stroke();
    } else if (pinched) {
      const s = r * 0.52;
      ctx.strokeStyle = 'rgba(20, 4, 8, 0.85)';
      ctx.lineWidth = 5.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-s, -s * 0.75);
      ctx.lineTo(s, s * 0.75);
      ctx.moveTo(s, -s * 0.75);
      ctx.lineTo(-s, s * 0.75);
      ctx.stroke();
      ctx.strokeStyle = isDead ? '#6f8b92' : '#73ecff';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(-s, -s * 0.75);
      ctx.lineTo(s, s * 0.75);
      ctx.moveTo(s, -s * 0.75);
      ctx.lineTo(-s, s * 0.75);
      ctx.stroke();
    }

    ctx.restore();
  }

  drawMarrow(ctx, organs, o, time, isDead = false) {
    const x = organs[o];
    const y = organs[o + 1];
    const r = Math.max(organs[o + 2], 8);
    const phase = organs[o + 5];
    const prod = isDead ? 0 : clamp(organs[o + 6], 0, 1.5);
    const pulse = isDead ? 1 : (1 + Math.sin(time * 2.4 + phase) * 0.045 + prod * 0.06);

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(pulse, 1 / Math.sqrt(pulse) * 0.99);

    if (!isDead) {
      const g = ctx.createRadialGradient(0, 0, r * 0.1, 0, 0, r * 1.35);
      g.addColorStop(0, `rgba(255, 166, 62, ${0.22 + prod * 0.16})`);
      g.addColorStop(0.6, 'rgba(196, 64, 34, 0.14)');
      g.addColorStop(1, 'rgba(140, 20, 16, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.35, 0, TWO_PI);
      ctx.fill();
    }

    const body = ctx.createRadialGradient(-r * 0.22, -r * 0.22, r * 0.1, 0, 0, r * 1.05);
    if (isDead) {
      body.addColorStop(0, '#5d4b4a');
      body.addColorStop(0.55, '#3b2e31');
      body.addColorStop(1, '#1d1619');
    } else {
      body.addColorStop(0, '#ffae54');
      body.addColorStop(0.45, '#be4424');
      body.addColorStop(0.85, '#6d171c');
      body.addColorStop(1, '#3b0910');
    }
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 1.06, r * 0.84, 0.14, 0, TWO_PI);
    ctx.fill();

    for (let k = 0; k < 6; k++) {
      const ang = (k / 6) * TWO_PI + phase * 0.3;
      const dist = r * (0.28 + (k % 2) * 0.22);
      const vx = Math.cos(ang) * dist;
      const vy = Math.sin(ang) * dist * 0.78;
      const vr = r * (0.14 + (k % 3) * 0.04);
      ctx.fillStyle = isDead
        ? 'rgba(104, 88, 92, 0.26)'
        : `rgba(255, 206, 118, ${0.28 + 0.18 * Math.sin(time * 3 + k)})`;
      ctx.beginPath();
      ctx.arc(vx, vy, vr, 0, TWO_PI);
      ctx.fill();
    }

    ctx.restore();
  }

  drawLinks(ctx, links, nLinks, time) {
    if (nLinks <= 0) return;
    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < nLinks; i++) {
      const o = i * STRIDE_LINK;
      const x0 = links[o];
      const y0 = links[o + 1];
      const x1 = links[o + 2];
      const y1 = links[o + 3];
      const kind = Math.round(links[o + 4]);
      const alpha = clamp(links[o + 5], 0, 1);
      if (alpha <= 0.02) continue;

      const mx = (x0 + x1) * 0.5;
      const my = (y0 + y1) * 0.5;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const lenSq = dx * dx + dy * dy;
      if (lenSq > MAX_LINK_LEN_SQ || lenSq < 0.25) continue;
      const len = Math.sqrt(lenSq);
      const nx = -dy / len;
      const ny = dx / len;

      if (kind === LINK_FIBRIN) {
        const wobble = Math.sin(time * 6 + i * 1.7) * 2.1;
        ctx.strokeStyle = `rgba(255, 190, 48, ${alpha * 0.34})`;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(mx + nx * wobble, my + ny * wobble, x1, y1);
        ctx.stroke();

        ctx.strokeStyle = `rgba(255, 232, 130, ${alpha * 0.9})`;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(mx + nx * wobble, my + ny * wobble, x1, y1);
        ctx.stroke();
      } else if (kind === LINK_PSEUDOPOD) {
        const wobble = Math.sin(time * 8 + i * 2.3) * 2.6;
        ctx.strokeStyle = `rgba(170, 224, 255, ${alpha * 0.28})`;
        ctx.lineWidth = 4.6;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(mx + nx * wobble, my + ny * wobble, x1, y1);
        ctx.stroke();

        ctx.strokeStyle = `rgba(242, 250, 255, ${alpha * 0.78})`;
        ctx.lineWidth = 1.85;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(mx + nx * wobble, my + ny * wobble, x1, y1);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  drawCells(ctx, cells, nCells, time) {
    if (nCells <= 0) return;

    for (let i = 0; i < nCells; i++) {
      const o = i * STRIDE_CELL;
      const x = cells[o];
      const y = cells[o + 1];
      const r = Math.max(cells[o + 2], 1.2);
      const angle = cells[o + 3];
      const kind = Math.round(cells[o + 4]);
      const o2 = cells[o + 5];
      const flags = cells[o + 6];
      const phase = cells[o + 7];

      if (kind === CELL_ERY) {
        const [cr, cg, cb] = cellEryRgb(o2);
        const er = r * 0.9;
        const tilt = 0.62 + 0.14 * Math.sin(phase * 1.4 + time * 1.8);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(angle);
        ctx.scale(1, tilt);

        ctx.fillStyle = `rgb(${cr}, ${cg}, ${cb})`;
        ctx.beginPath();
        ctx.arc(0, 0, er, 0, TWO_PI);
        ctx.fill();

        ctx.fillStyle = `rgba(${(cr * 0.34) | 0}, ${(cg * 0.22) | 0}, ${(cb * 0.34) | 0}, 0.78)`;
        ctx.beginPath();
        ctx.arc(0, 0, er * 0.44, 0, TWO_PI);
        ctx.fill();

        ctx.strokeStyle = `rgba(${Math.min(255, cr + 72)}, ${Math.min(255, cg + 76)}, ${Math.min(255, cb + 70)}, 0.76)`;
        ctx.lineWidth = Math.max(0.75, er * 0.2);
        ctx.beginPath();
        ctx.arc(0, 0, er * 0.84, -Math.PI * 0.85, Math.PI * 0.1);
        ctx.stroke();
        ctx.restore();
      } else if (kind === CELL_THR) {
        const clotting = flags > 0.5;
        const pulse = clotting ? 1.12 + 0.14 * Math.sin(time * 12 + phase) : 1;
        const pr = r * 0.84 * pulse;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(angle + time * (clotting ? 2.4 : 0.6));

        const gg = ctx.createRadialGradient(0, 0, 0, 0, 0, pr * (clotting ? 2.1 : 1.55));
        gg.addColorStop(0, clotting ? 'rgba(255, 224, 96, 0.68)' : 'rgba(245, 198, 76, 0.28)');
        gg.addColorStop(1, 'rgba(245, 178, 40, 0)');
        ctx.fillStyle = gg;
        ctx.beginPath();
        ctx.arc(0, 0, pr * (clotting ? 2.1 : 1.55), 0, TWO_PI);
        ctx.fill();

        const spikes = 7;
        ctx.fillStyle = clotting ? '#ffe87c' : '#f5c64c';
        ctx.beginPath();
        for (let k = 0; k < spikes * 2; k++) {
          const a = (k / (spikes * 2)) * TWO_PI;
          const rad = k % 2 === 0 ? pr * 1.24 : pr * 0.48;
          const px = Math.cos(a) * rad;
          const py = Math.sin(a) * rad;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#fff8dc';
        ctx.beginPath();
        ctx.arc(0, 0, pr * 0.26, 0, TWO_PI);
        ctx.fill();
        ctx.restore();
      } else if (kind === CELL_LEU) {
        const attacking = flags > 0.5;
        const lr = r * 0.9;
        ctx.save();
        ctx.translate(x, y);

        const hg = ctx.createRadialGradient(0, 0, lr * 0.2, 0, 0, lr * (attacking ? 1.85 : 1.4));
        hg.addColorStop(0, attacking ? 'rgba(235, 248, 255, 0.52)' : 'rgba(214, 232, 255, 0.2)');
        hg.addColorStop(1, 'rgba(170, 210, 255, 0)');
        ctx.fillStyle = hg;
        ctx.beginPath();
        ctx.arc(0, 0, lr * (attacking ? 1.85 : 1.4), 0, TWO_PI);
        ctx.fill();

        const lobes = 7;
        ctx.fillStyle = attacking ? 'rgba(248, 252, 255, 0.78)' : 'rgba(228, 238, 252, 0.62)';
        ctx.beginPath();
        for (let k = 0; k <= 20; k++) {
          const a = (k / 20) * TWO_PI;
          const bump = 1 + 0.14 * Math.sin(a * lobes + time * 3.5 + phase) + 0.08 * Math.cos(a * 3 - time * 2.2);
          const px = Math.cos(a) * lr * bump;
          const py = Math.sin(a) * lr * bump;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = attacking ? 'rgba(192, 236, 255, 0.85)' : 'rgba(186, 212, 248, 0.45)';
        ctx.lineWidth = 1.05;
        ctx.stroke();

        ctx.fillStyle = 'rgba(128, 126, 206, 0.42)';
        ctx.beginPath();
        ctx.arc(-lr * 0.22, -lr * 0.1, lr * 0.32, 0, TWO_PI);
        ctx.arc(lr * 0.2, lr * 0.14, lr * 0.28, 0, TWO_PI);
        ctx.fill();
        ctx.restore();
      } else if (kind === CELL_BAC) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(angle + Math.sin(time * 8 + phase) * 0.18);

        const len = r * 1.45;
        const rad = Math.max(r * 0.58, 2.2);

        const bg = ctx.createRadialGradient(0, 0, 0, 0, 0, len * 1.65);
        bg.addColorStop(0, 'rgba(136, 255, 58, 0.55)');
        bg.addColorStop(1, 'rgba(64, 210, 20, 0)');
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(0, 0, len * 1.65, 0, TWO_PI);
        ctx.fill();

        ctx.strokeStyle = 'rgba(154, 255, 86, 0.82)';
        ctx.lineWidth = 1.2;
        ctx.lineCap = 'round';
        for (let f = -1; f <= 1; f++) {
          const w1 = Math.sin(time * 14 + phase + f * 1.6) * rad * 1.1;
          const w2 = Math.cos(time * 14 + phase + f * 1.3) * rad * 1.2;
          ctx.beginPath();
          ctx.moveTo(-len * 0.55, f * rad * 0.35);
          ctx.bezierCurveTo(-len * 1.1, f * rad * 0.6 + w1, -len * 1.55, w2, -len * 2.0, f * rad * 0.4 - w1 * 0.6);
          ctx.stroke();
        }

        const cap = ctx.createLinearGradient(0, -rad, 0, rad);
        cap.addColorStop(0, '#dcff9c');
        cap.addColorStop(0.5, '#6df229');
        cap.addColorStop(1, '#267d0c');
        ctx.fillStyle = cap;
        ctx.beginPath();
        ctx.roundRect(-len * 0.72, -rad, len * 1.44, rad * 2, rad);
        ctx.fill();

        ctx.fillStyle = 'rgba(20, 74, 8, 0.48)';
        ctx.beginPath();
        ctx.arc(-len * 0.25, 0, rad * 0.36, 0, TWO_PI);
        ctx.arc(len * 0.22, 0, rad * 0.34, 0, TWO_PI);
        ctx.fill();
        ctx.restore();
      } else if (kind === CELL_DROP) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(angle + Math.PI * 0.5);
        const dg = ctx.createRadialGradient(-r * 0.2, -r * 0.2, 0, 0, 0, r * 1.3);
        dg.addColorStop(0, '#ff8e92');
        dg.addColorStop(0.4, '#e0162b');
        dg.addColorStop(1, '#680510');
        ctx.fillStyle = dg;
        ctx.beginPath();
        ctx.moveTo(0, -r * 1.45);
        ctx.bezierCurveTo(r * 0.9, -r * 0.2, r * 1.0, r * 0.95, 0, r * 1.05);
        ctx.bezierCurveTo(-r * 1.0, r * 0.95, -r * 0.9, -r * 0.2, 0, -r * 1.45);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(255, 226, 220, 0.8)';
        ctx.beginPath();
        ctx.arc(-r * 0.28, r * 0.12, Math.max(0.8, r * 0.24), 0, TWO_PI);
        ctx.fill();
        ctx.restore();
      } else if (kind === CELL_GAS) {
        const isO2 = o2 > 0.5;
        ctx.save();
        ctx.translate(x, y);
        ctx.globalAlpha = 0.62;
        if (isO2) {
          ctx.strokeStyle = '#73f0ff';
          ctx.lineWidth = Math.max(1.2, r * 0.22);
          ctx.fillStyle = 'rgba(89, 227, 245, 0.16)';
        } else {
          ctx.strokeStyle = 'rgba(154, 96, 148, 0.68)';
          ctx.lineWidth = Math.max(1.1, r * 0.18);
          ctx.fillStyle = 'rgba(98, 52, 92, 0.22)';
        }
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, TWO_PI);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  drawSkinOverlay(ctx, lobes, nLobes, hull, skinOpacity, time) {
    if (nLobes <= 0 || !hull.outerLoop || hull.outerLoop.length < 3) return;

    const bounds = hull.bounds;
    const alpha = clamp(skinOpacity, 0, 1);
    const w = Math.max(bounds.maxX - bounds.minX, 60);
    const h = Math.max(bounds.maxY - bounds.minY, 60);
    const maxDim = Math.max(w, h);

    let avgO2 = 0, avgBvol = 0, avgInflam = 0, avgPanic = 0;
    for (let i = 0; i < nLobes; i++) {
      const o = i * STRIDE_LOBE;
      avgO2 += clamp(lobes[o + 4], 0, 1);
      avgBvol += clamp(lobes[o + 5], 0, 1.2);
      avgInflam += clamp(lobes[o + 6], 0, 1.4);
      avgPanic += clamp(lobes[o + 10], 0, 1);
    }
    avgO2 /= nLobes;
    avgBvol /= nLobes;
    avgInflam /= nLobes;
    avgPanic /= nLobes;

    let midR = lerp(112, 174, avgO2);
    let midG = lerp(26, 38, avgO2);
    let midB = lerp(52, 28, avgO2);
    let hiR = lerp(152, 218, avgO2);
    let hiG = lerp(48, 68, avgO2);
    let hiB = lerp(82, 46, avgO2);
    if (avgInflam > 0.05) {
      const f = clamp(avgInflam * 0.65, 0, 0.8);
      midR = lerp(midR, 238, f);
      midG = lerp(midG, 88, f);
      midB = lerp(midB, 26, f);
      hiR = lerp(hiR, 255, f);
      hiG = lerp(hiG, 134, f);
      hiB = lerp(hiB, 52, f);
    }
    if (avgBvol < 0.72) {
      const pale = clamp((0.72 - avgBvol) * 0.58, 0, 0.42);
      midR = lerp(midR, 148, pale);
      midG = lerp(midG, 108, pale);
      midB = lerp(midB, 106, pale);
    }

    ctx.save();
    clipHull(ctx, hull);

    // 1. Unified glossy translucent meat body gradient
    if (alpha > 0.005) {
      ctx.save();
      ctx.globalAlpha = alpha;
      const bodyGrad = ctx.createRadialGradient(
        bounds.cx - w * 0.2, bounds.cy - h * 0.22, maxDim * 0.04,
        bounds.cx, bounds.cy, maxDim * 0.74
      );
      bodyGrad.addColorStop(0, `rgb(${hiR | 0}, ${hiG | 0}, ${hiB | 0})`);
      bodyGrad.addColorStop(0.48, `rgb(${midR | 0}, ${midG | 0}, ${midB | 0})`);
      bodyGrad.addColorStop(0.84, '#5b0f0f');
      bodyGrad.addColorStop(1, '#2d0607');
      ctx.fillStyle = bodyGrad;
      ctx.fillRect(bounds.minX - 60, bounds.minY - 60, w + 120, h + 120);

      // Subsurface capillary veins
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const drawCap = (pts, color, lw) => {
        if (pts.length < 2) return;
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.moveTo(bounds.minX + pts[0][0] * w, bounds.minY + pts[0][1] * h);
        for (let k = 1; k < pts.length - 1; k++) {
          const px = bounds.minX + pts[k][0] * w;
          const py = bounds.minY + pts[k][1] * h;
          const nx = bounds.minX + pts[k + 1][0] * w;
          const ny = bounds.minY + pts[k + 1][1] * h;
          ctx.quadraticCurveTo(px, py, (px + nx) * 0.5, (py + ny) * 0.5);
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(bounds.minX + last[0] * w, bounds.minY + last[1] * h);
        ctx.stroke();
      };
      for (let i = 0; i < this.subCapillaries.length; i++) {
        const v = this.subCapillaries[i];
        const col = v.violet
          ? `rgba(116, 28, 72, ${v.alpha * 1.15})`
          : `rgba(196, 36, 44, ${v.alpha * 1.25})`;
        drawCap(v.pts, col, v.width);
        if (v.fork.length >= 2) drawCap(v.fork, col, v.width * 0.72);
      }
      ctx.restore();

      // Organic wet skin pores
      for (let i = 0; i < nLobes; i++) {
        const o = i * STRIDE_LOBE;
        const cx = lobes[o];
        const cy = lobes[o + 1];
        const hw = lobes[o + 2];
        const hh = lobes[o + 3];
        for (let p = 0; p < this.pores.length; p++) {
          const pore = this.pores[p];
          const px = cx + pore.ox * hw * 0.44;
          const py = cy + pore.oy * hh * 0.42;
          ctx.fillStyle = `rgba(48, 4, 10, ${pore.alpha * 0.75})`;
          ctx.beginPath();
          ctx.ellipse(px, py, hw * pore.r * 0.85, hh * pore.r * 0.62, p + i, 0, TWO_PI);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // Per-lobe physiological tinting (Fever, Hypothermia, Hypoxia, Shock, Necrotic Death)
    for (let i = 0; i < nLobes; i++) {
      const o = i * STRIDE_LOBE;
      const cx = lobes[o];
      const cy = lobes[o + 1];
      const hw = lobes[o + 2];
      const hh = lobes[o + 3];
      const o2 = clamp(lobes[o + 4], 0, 1);
      const bVol = clamp(lobes[o + 5], 0, 1.2);
      const inflam = clamp(lobes[o + 6], 0, 1.4);
      const tempC = Number.isFinite(lobes[o + 13]) && lobes[o + 13] > 1 ? lobes[o + 13] : 37.0;
      const deathCause = Math.round(lobes[o + 15] || 0);
      const deathAnim = clamp(lobes[o + 16] || 0, 0, 1);
      const lr = Math.max(hw, hh) * 1.18;

      if (deathCause > 0) {
        // Cold necrotic ash-plum wash + faint dark crack veins
        const fade = smoothstep(0, 0.7, deathAnim);
        const ng = ctx.createRadialGradient(cx, cy, hw * 0.1, cx, cy, lr);
        ng.addColorStop(0, `rgba(74, 62, 76, ${0.68 * fade})`);
        ng.addColorStop(0.62, `rgba(44, 34, 48, ${0.78 * fade})`);
        ng.addColorStop(1, `rgba(26, 20, 30, ${0.56 * fade})`);
        ctx.fillStyle = ng;
        ctx.beginPath();
        ctx.arc(cx, cy, lr, 0, TWO_PI);
        ctx.fill();

        // Dark necrotic fissure veins
        ctx.strokeStyle = `rgba(14, 8, 16, ${0.58 * fade})`;
        ctx.lineWidth = 1.4;
        for (let k = 0; k < 5; k++) {
          const ang = (k / 5) * TWO_PI + i * 0.9;
          const x1 = cx + Math.cos(ang) * hw * 0.2;
          const y1 = cy + Math.sin(ang) * hh * 0.2;
          const x2 = cx + Math.cos(ang + 0.24) * hw * 0.56;
          const y2 = cy + Math.sin(ang + 0.24) * hh * 0.56;
          const x3 = cx + Math.cos(ang - 0.12) * hw * 0.9;
          const y3 = cy + Math.sin(ang - 0.12) * hh * 0.9;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.lineTo(x3, y3);
          ctx.stroke();
        }
        continue;
      }

      // Fever (> 38.6 C): flushed warm amber-orange glow
      if (tempC > 38.6) {
        const f = clamp((tempC - 38.6) / 3.2, 0, 1);
        const fg = ctx.createRadialGradient(cx, cy, hw * 0.08, cx, cy, lr);
        fg.addColorStop(0, `rgba(255, 134, 36, ${0.34 * f})`);
        fg.addColorStop(1, 'rgba(255, 86, 18, 0)');
        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.arc(cx, cy, lr, 0, TWO_PI);
        ctx.fill();
      } else if (inflam > 0.12) {
        const ig = ctx.createRadialGradient(cx - hw * 0.14, cy - hh * 0.18, hw * 0.08, cx, cy, lr);
        ig.addColorStop(0, `rgba(255, 118, 36, ${clamp(inflam * 0.36, 0, 0.44)})`);
        ig.addColorStop(1, 'rgba(91, 15, 15, 0)');
        ctx.fillStyle = ig;
        ctx.beginPath();
        ctx.arc(cx, cy, lr, 0, TWO_PI);
        ctx.fill();
      }

      // Hypothermia (< 35.0 C): icy desaturated pale blue-violet chill glaze
      if (tempC < 35.0) {
        const c = clamp((35.0 - tempC) / 4.2, 0, 1);
        const cg = ctx.createRadialGradient(cx, cy, hw * 0.12, cx, cy, lr);
        cg.addColorStop(0, `rgba(176, 206, 246, ${0.28 * c})`);
        cg.addColorStop(0.65, `rgba(118, 146, 210, ${0.34 * c})`);
        cg.addColorStop(1, 'rgba(84, 98, 168, 0)');
        ctx.fillStyle = cg;
        ctx.beginPath();
        ctx.arc(cx, cy, lr, 0, TWO_PI);
        ctx.fill();
      }

      // Hypoxia (o2 < 0.45): deep cyanotic indigo-plum tint
      if (o2 < 0.45) {
        const hy = clamp((0.45 - o2) / 0.45, 0, 1);
        const hg = ctx.createRadialGradient(cx, cy, hw * 0.1, cx, cy, lr);
        hg.addColorStop(0, `rgba(82, 26, 116, ${0.42 * hy})`);
        hg.addColorStop(1, 'rgba(42, 16, 78, 0)');
        ctx.fillStyle = hg;
        ctx.beginPath();
        ctx.arc(cx, cy, lr, 0, TWO_PI);
        ctx.fill();
      }

      // Shock (bloodVol < 0.45): drained pale rose-ash tint
      if (bVol < 0.45) {
        const sh = clamp((0.45 - bVol) / 0.45, 0, 1);
        const sg = ctx.createRadialGradient(cx, cy, hw * 0.1, cx, cy, lr);
        sg.addColorStop(0, `rgba(218, 198, 196, ${0.36 * sh})`);
        sg.addColorStop(1, 'rgba(178, 152, 150, 0)');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(cx, cy, lr, 0, TWO_PI);
        ctx.fill();
      }
    }

    // 2. Internal recessed cross-fold seams between every orthogonally adjacent lobe pair
    const glossA = lerp(0.28, 0.9, alpha);
    const seams = hull.seams;
    if (seams && seams.length > 0) {
      ctx.save();
      ctx.lineCap = 'round';
      for (let i = 0; i < seams.length; i++) {
        const s = seams[i];
        if (s.vertical) {
          ctx.strokeStyle = `rgba(38, 4, 6, ${0.18 + alpha * 0.24})`;
          ctx.lineWidth = 22;
          ctx.beginPath();
          ctx.moveTo(s.mx, s.my - s.halfLen);
          ctx.quadraticCurveTo(s.mx + 2, s.my, s.mx, s.my + s.halfLen);
          ctx.stroke();

          ctx.strokeStyle = `rgba(26, 2, 5, ${0.34 + alpha * 0.34})`;
          ctx.lineWidth = 5.5;
          ctx.beginPath();
          ctx.moveTo(s.mx, s.my - s.halfLen * 0.92);
          ctx.quadraticCurveTo(s.mx + 2, s.my, s.mx, s.my + s.halfLen * 0.92);
          ctx.stroke();

          ctx.strokeStyle = `rgba(255, 208, 192, ${glossA * 0.24})`;
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.moveTo(s.mx + 8, s.my - s.halfLen * 0.72);
          ctx.quadraticCurveTo(s.mx + 10, s.my, s.mx + 7, s.my + s.halfLen * 0.65);
          ctx.stroke();
        } else {
          ctx.strokeStyle = `rgba(38, 4, 6, ${0.18 + alpha * 0.24})`;
          ctx.lineWidth = 20;
          ctx.beginPath();
          ctx.moveTo(s.mx - s.halfLen, s.my);
          ctx.quadraticCurveTo(s.mx, s.my + 3, s.mx + s.halfLen, s.my);
          ctx.stroke();

          ctx.strokeStyle = `rgba(26, 2, 5, ${0.32 + alpha * 0.32})`;
          ctx.lineWidth = 5.2;
          ctx.beginPath();
          ctx.moveTo(s.mx - s.halfLen * 0.92, s.my);
          ctx.quadraticCurveTo(s.mx, s.my + 3, s.mx + s.halfLen * 0.92, s.my);
          ctx.stroke();

          ctx.strokeStyle = `rgba(255, 214, 198, ${glossA * 0.26})`;
          ctx.lineWidth = 3.0;
          ctx.beginPath();
          ctx.moveTo(s.mx - s.halfLen * 0.74, s.my + 8);
          ctx.quadraticCurveTo(s.mx, s.my + 10.5, s.mx + s.halfLen * 0.72, s.my + 8);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 3. Soft inner bevel shadow
    ctx.strokeStyle = `rgba(28, 3, 5, ${0.42 + alpha * 0.38})`;
    ctx.lineWidth = 22;
    strokeHull(ctx, hull);

    ctx.strokeStyle = `rgba(92, 12, 14, ${0.26 + alpha * 0.24})`;
    ctx.lineWidth = 10;
    strokeHull(ctx, hull);

    // 4. Dramatic wet specular catchlights
    const sheenShift = Math.sin(time * 0.9) * 3;
    ctx.save();
    ctx.translate(bounds.minX + w * 0.24, bounds.minY + h * 0.14 + sheenShift * 0.3);
    ctx.rotate(-0.22);
    const sp1 = ctx.createRadialGradient(0, 0, 2, 0, 0, w * 0.26);
    sp1.addColorStop(0, `rgba(255, 238, 226, ${glossA * 0.46})`);
    sp1.addColorStop(0.45, `rgba(255, 176, 152, ${glossA * 0.2})`);
    sp1.addColorStop(1, 'rgba(255, 130, 110, 0)');
    ctx.fillStyle = sp1;
    ctx.beginPath();
    ctx.ellipse(0, 0, w * 0.26, h * 0.085, 0, 0, TWO_PI);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.translate(bounds.minX + w * 0.14, bounds.minY + h * 0.12);
    ctx.rotate(-0.55);
    ctx.fillStyle = `rgba(255, 244, 238, ${glossA * 0.56})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, w * 0.055, h * 0.018, 0, 0, TWO_PI);
    ctx.fill();
    ctx.restore();

    ctx.restore(); // end hull clip

    // Outer wet Fresnel rim highlight
    ctx.save();
    ctx.strokeStyle = avgPanic > 0.4
      ? `rgba(255, 134, 112, ${glossA * 0.58})`
      : `rgba(235, 92, 78, ${glossA * 0.42})`;
    ctx.lineWidth = 2.1;
    strokeHull(ctx, hull);
    ctx.restore();
  }

  // Rising fever shimmer rings & elastic spawn graft blooms outside clip
  drawLobeAuras(ctx, lobes, nLobes, time) {
    ctx.save();
    for (let i = 0; i < nLobes; i++) {
      const o = i * STRIDE_LOBE;
      const cx = lobes[o];
      const cy = lobes[o + 1];
      const hw = lobes[o + 2];
      const hh = lobes[o + 3];
      const tempC = Number.isFinite(lobes[o + 13]) && lobes[o + 13] > 1 ? lobes[o + 13] : 37.0;
      const deathCause = Math.round(lobes[o + 15] || 0);
      const spawnAnim = lobes[o + 17] ?? 1;

      if (spawnAnim < 0.999) {
        const t = clamp(spawnAnim, 0, 1);
        const fade = 1 - t;
        const r = Math.max(hw, hh) * (0.55 + t * 0.85);
        ctx.strokeStyle = `rgba(255, 212, 168, ${fade * 0.78})`;
        ctx.lineWidth = 3.5 * fade + 1;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, TWO_PI);
        ctx.stroke();

        const bg = ctx.createRadialGradient(cx, cy, r * 0.2, cx, cy, r);
        bg.addColorStop(0, `rgba(255, 152, 118, ${fade * 0.28})`);
        bg.addColorStop(1, 'rgba(255, 120, 88, 0)');
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, TWO_PI);
        ctx.fill();
      }

      if (deathCause === 0 && tempC > 38.6) {
        const intensity = clamp((tempC - 38.6) / 3.0, 0.2, 1);
        for (let k = 0; k < 2; k++) {
          const p = ((time * 0.7 + k * 0.5 + i * 0.31) % 1 + 1) % 1;
          const fade = Math.sin(p * Math.PI) * intensity;
          const ry = cy - p * 44;
          const rx = Math.max(hw, hh) * (0.85 + p * 0.32);
          ctx.strokeStyle = `rgba(255, 154, 52, ${fade * 0.48})`;
          ctx.lineWidth = 2.0 + fade * 1.4;
          ctx.beginPath();
          ctx.ellipse(cx, ry, rx, rx * 0.72, 0, 0, TWO_PI);
          ctx.stroke();
        }
      }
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

  drawSurfaceOrgans(ctx, organs, nOrgans, lobes, nLobes, time) {
    const wounds = this._wounds;
    const mouths = this._mouths;
    const eyeGroups = this._eyeGroups;
    const singleEyes = this._singleEyes;
    wounds.length = 0;
    mouths.length = 0;
    eyeGroups.clear();
    singleEyes.length = 0;

    for (let i = 0; i < nOrgans; i++) {
      const o = i * STRIDE_ORGAN;
      const kind = Math.round(organs[o + 3]);
      if (kind === ORG_WOUND) {
        wounds.push(o);
      } else if (kind === ORG_MOUTH) {
        mouths.push(o);
      } else if (kind === ORG_EYE) {
        const gCode = Math.round(organs[o + 10]);
        if (gCode === 1 || gCode === 2) {
          const lobeIdx = Math.round(organs[o + 4]);
          let grp = eyeGroups.get(lobeIdx);
          if (!grp) {
            grp = { left: -1, right: -1, lobeIdx };
            eyeGroups.set(lobeIdx, grp);
          }
          if (gCode === 1) grp.left = o;
          else grp.right = o;
        }
        singleEyes.push(o);
      }
    }

    for (let i = 0; i < wounds.length; i++) {
      this.drawWound(ctx, organs, wounds[i], time);
    }

    for (let i = 0; i < mouths.length; i++) {
      const o = mouths[i];
      const lobeIdx = Math.round(organs[o + 4]);
      const isDead = this._lobeIsDead(lobes, nLobes, lobeIdx);
      const [sx, sy] = this._shudderOffset(lobes, nLobes, lobeIdx, time);
      this.drawMouth(ctx, organs, o, time, isDead, sx, sy);
    }

    for (let i = 0; i < singleEyes.length; i++) {
      const o = singleEyes[i];
      const lobeIdx = Math.round(organs[o + 4]);
      const isDead = this._lobeIsDead(lobes, nLobes, lobeIdx);
      const [sx, sy] = this._shudderOffset(lobes, nLobes, lobeIdx, time);
      this.drawEye(ctx, organs, o, time, isDead, sx, sy);
    }

    eyeGroups.forEach((grp) => {
      const isDead = this._lobeIsDead(lobes, nLobes, grp.lobeIdx);
      const [sx, sy] = this._shudderOffset(lobes, nLobes, grp.lobeIdx, time);
      if (grp.left >= 0 && grp.right >= 0) {
        this.drawUnifiedGlasses(ctx, organs, grp.left, grp.right, time, isDead, sx, sy);
      } else {
        const only = grp.left >= 0 ? grp.left : grp.right;
        if (only >= 0) this.drawSingleGlassesFallback(ctx, organs, only, time, isDead, sx, sy);
      }
    });
  }

  drawEye(ctx, organs, o, time, isDead = false, sx = 0, sy = 0) {
    const x = organs[o] + sx;
    const y = organs[o + 1] + sy;
    const baseR = Math.max(organs[o + 2], 7);
    const pupilVal = clamp(organs[o + 6], 0.15, 1.0);
    const lookAngle = organs[o + 7];
    const rawEyelid = clamp(organs[o + 8], 0, 1);
    const eyelid = isDead ? Math.max(rawEyelid, 0.38) : Math.max(rawEyelid, 0.18);
    const sizeVariant = organs[o + 11];
    const r = baseR * (sizeVariant > 0.2 ? clamp(0.88 + sizeVariant * 0.14, 0.85, 1.25) : 1.0);

    ctx.save();
    ctx.translate(x, y);

    // Recessed socket
    const sock = ctx.createRadialGradient(0, r * 0.06, r * 0.72, 0, r * 0.06, r * 1.62);
    sock.addColorStop(0, isDead ? 'rgba(18, 12, 22, 0.88)' : 'rgba(22, 2, 5, 0.82)');
    sock.addColorStop(0.55, isDead ? 'rgba(42, 32, 46, 0.56)' : 'rgba(54, 7, 10, 0.56)');
    sock.addColorStop(1, 'rgba(54, 7, 10, 0)');
    ctx.fillStyle = sock;
    ctx.beginPath();
    ctx.arc(0, r * 0.06, r * 1.62, 0, TWO_PI);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TWO_PI);
    ctx.clip();

    if (isDead) {
      // Glazed milky-grey dead sclera
      const sclera = ctx.createRadialGradient(-r * 0.15, -r * 0.18, r * 0.1, 0, 0, r * 1.15);
      sclera.addColorStop(0, '#cfd4d8');
      sclera.addColorStop(0.6, '#989ea5');
      sclera.addColorStop(1, '#585a62');
      ctx.fillStyle = sclera;
      ctx.fillRect(-r - 2, -r - 2, r * 2 + 4, r * 2 + 4);

      // Crisp dark X-pupil
      const xr = r * 0.36;
      ctx.strokeStyle = '#181116';
      ctx.lineWidth = Math.max(2.6, r * 0.19);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-xr, -xr + r * 0.06);
      ctx.lineTo(xr, xr + r * 0.06);
      ctx.moveTo(xr, -xr + r * 0.06);
      ctx.lineTo(-xr, xr + r * 0.06);
      ctx.stroke();
    } else {
      const sclera = ctx.createRadialGradient(-r * 0.2, -r * 0.24, r * 0.08, 0, 0, r * 1.18);
      sclera.addColorStop(0, '#fff9ee');
      sclera.addColorStop(0.58, '#efd6c4');
      sclera.addColorStop(1, '#b86862');
      ctx.fillStyle = sclera;
      ctx.fillRect(-r - 2, -r - 2, r * 2 + 4, r * 2 + 4);

      ctx.strokeStyle = 'rgba(196, 30, 38, 0.48)';
      ctx.lineWidth = Math.max(0.65, r * 0.032);
      for (let v = 0; v < 8; v++) {
        const a = (v / 8) * TWO_PI + 0.3;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * r * 1.04, Math.sin(a) * r * 1.04);
        ctx.quadraticCurveTo(Math.cos(a + 0.14) * r * 0.74, Math.sin(a + 0.14) * r * 0.74, Math.cos(a - 0.09) * r * 0.5, Math.sin(a - 0.09) * r * 0.5);
        ctx.stroke();
      }

      const gazeX = Math.cos(lookAngle) * r * 0.26;
      const gazeY = Math.sin(lookAngle) * r * 0.22;
      const irisR = r * 0.47;

      const irisGrad = ctx.createRadialGradient(gazeX, gazeY, irisR * 0.08, gazeX, gazeY, irisR);
      irisGrad.addColorStop(0, '#f7c55c');
      irisGrad.addColorStop(0.45, '#c97622');
      irisGrad.addColorStop(0.84, '#662b10');
      irisGrad.addColorStop(1, '#260b06');
      ctx.fillStyle = irisGrad;
      ctx.beginPath();
      ctx.arc(gazeX, gazeY, irisR, 0, TWO_PI);
      ctx.fill();

      ctx.strokeStyle = 'rgba(255, 228, 146, 0.36)';
      ctx.lineWidth = Math.max(0.55, r * 0.024);
      for (let k = 0; k < 14; k++) {
        const a = (k / 14) * TWO_PI;
        ctx.beginPath();
        ctx.moveTo(gazeX + Math.cos(a) * irisR * 0.32, gazeY + Math.sin(a) * irisR * 0.32);
        ctx.lineTo(gazeX + Math.cos(a) * irisR * 0.88, gazeY + Math.sin(a) * irisR * 0.88);
        ctx.stroke();
      }

      const pupilR = irisR * (0.3 + pupilVal * 0.36);
      ctx.fillStyle = '#0c0305';
      ctx.beginPath();
      ctx.arc(gazeX, gazeY, pupilR, 0, TWO_PI);
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.beginPath();
      ctx.ellipse(gazeX - irisR * 0.34, gazeY - irisR * 0.36, r * 0.15, r * 0.1, -0.45, 0, TWO_PI);
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 250, 240, 0.72)';
      ctx.beginPath();
      ctx.arc(gazeX + irisR * 0.32, gazeY + irisR * 0.34, r * 0.055, 0, TWO_PI);
      ctx.fill();
    }

    // Slumped heavy eyelids (darker & colder when dead)
    const lidY = -r + r * (0.14 + eyelid * 1.12);
    const lidShadow = ctx.createLinearGradient(0, lidY, 0, lidY + r * 0.32);
    lidShadow.addColorStop(0, 'rgba(24, 4, 8, 0.56)');
    lidShadow.addColorStop(1, 'rgba(24, 4, 8, 0)');
    ctx.fillStyle = lidShadow;
    ctx.fillRect(-r - 2, lidY, r * 2 + 4, r * 0.34);

    ctx.fillStyle = isDead ? '#4a3d49' : '#8b1b20';
    ctx.beginPath();
    ctx.moveTo(-r - 2, -r - 2);
    ctx.lineTo(r + 2, -r - 2);
    ctx.lineTo(r + 2, lidY + r * 0.08);
    ctx.quadraticCurveTo(0, lidY - r * 0.1, -r - 2, lidY + r * 0.08);
    ctx.closePath();
    ctx.fill();

    const lowerLidY = r - r * (0.08 + eyelid * 0.58);
    ctx.fillStyle = isDead ? '#3b303a' : '#711418';
    ctx.beginPath();
    ctx.moveTo(-r - 2, r + 2);
    ctx.lineTo(r + 2, r + 2);
    ctx.lineTo(r + 2, lowerLidY - r * 0.05);
    ctx.quadraticCurveTo(0, lowerLidY + r * 0.12, -r - 2, lowerLidY - r * 0.05);
    ctx.closePath();
    ctx.fill();

    ctx.restore();

    ctx.strokeStyle = isDead ? '#221a24' : '#330609';
    ctx.lineWidth = Math.max(1.8, r * 0.11);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TWO_PI);
    ctx.stroke();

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

  drawMouth(ctx, organs, o, time, isDead = false, sx = 0, sy = 0) {
    const x = organs[o] + sx;
    const y = organs[o + 1] + sy;
    const r = Math.max(organs[o + 2], 8);
    const mood = isDead ? -0.95 : clamp(organs[o + 6], -1, 1);

    ctx.save();
    ctx.translate(x, y);

    const w = r * lerp(0.95, 1.42, (mood + 1) * 0.5);
    const curve = isDead ? -r * 0.46 : mood * r * 0.52;
    const openH = isDead ? r * 0.34 : (lerp(r * 0.54, r * 0.12, smoothstep(-0.8, 0.4, mood)) + Math.sin(time * 2.8) * 0.8);

    ctx.fillStyle = '#140208';
    ctx.beginPath();
    ctx.moveTo(-w, -curve * 0.25);
    ctx.quadraticCurveTo(0, curve - openH * 0.45, w, -curve * 0.25);
    ctx.quadraticCurveTo(0, curve + openH * 1.15, -w, -curve * 0.25);
    ctx.closePath();
    ctx.fill();

    if (!isDead && openH > r * 0.2) {
      ctx.fillStyle = 'rgba(130, 24, 40, 0.75)';
      ctx.beginPath();
      ctx.ellipse(0, curve + openH * 0.36, w * 0.48, openH * 0.28, 0, 0, TWO_PI);
      ctx.fill();
    }

    ctx.strokeStyle = isDead ? '#48353f' : '#6c0d1b';
    ctx.lineWidth = Math.max(2.6, r * 0.14);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-w, -curve * 0.25);
    ctx.quadraticCurveTo(0, curve - openH * 0.45, w, -curve * 0.25);
    ctx.stroke();

    ctx.strokeStyle = isDead ? 'rgba(148, 128, 140, 0.28)' : 'rgba(255, 152, 150, 0.48)';
    ctx.lineWidth = Math.max(1.6, r * 0.09);
    ctx.beginPath();
    ctx.moveTo(-w * 0.62, curve * 0.48 + openH * 0.62);
    ctx.quadraticCurveTo(0, curve + openH * 1.15 + 1.5, w * 0.62, curve * 0.48 + openH * 0.62);
    ctx.stroke();

    ctx.restore();
  }

  drawWound(ctx, organs, o, time) {
    const x = organs[o];
    const y = organs[o + 1];
    const r = Math.max(organs[o + 2], 6);
    const phase = organs[o + 5];
    const clot = clamp(organs[o + 6], 0, 1);
    const bleed = clamp(organs[o + 8], 0, 1);
    const rawAngle = organs[o + 10];
    const rawHalfLen = organs[o + 11];
    const angle = Number.isFinite(rawAngle) && rawHalfLen > 0.1 ? rawAngle : (organs[o + 7] || phase);
    const halfL = rawHalfLen > 0.1 ? clamp(rawHalfLen, 10, 34) : r * 1.25;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);

    const ooze = (1 - clot * 0.62) * (0.45 + bleed * 0.55);
    const wg = ctx.createRadialGradient(0, 0, halfL * 0.1, 0, 0, halfL * 1.38);
    wg.addColorStop(0, `rgba(218, 22, 32, ${0.52 * ooze})`);
    wg.addColorStop(0.55, `rgba(98, 8, 16, ${0.32 * ooze})`);
    wg.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = wg;
    ctx.beginPath();
    ctx.ellipse(0, 0, halfL * 1.42, halfL * 0.85, 0, 0, TWO_PI);
    ctx.fill();

    const openAmt = 1 - clot * 0.72;
    const pulse = bleed > 0.1 ? Math.sin(time * 6.5 + phase) * 0.55 * bleed : 0;
    const tearW = Math.max(1.8, r * 0.44 * openAmt + pulse);
    const jag = (idx) => Math.sin(phase * 13.7 + idx * 4.31) * tearW * 0.34;

    ctx.fillStyle = `rgba(196, 52, 48, ${0.55 * (1 - clot * 0.45)})`;
    ctx.beginPath();
    ctx.moveTo(-halfL * 1.05, 0);
    ctx.lineTo(-halfL * 0.55, -tearW * 1.18 + jag(1));
    ctx.lineTo(-halfL * 0.08, -tearW * 1.02 + jag(2));
    ctx.lineTo(halfL * 0.46, -tearW * 1.2 + jag(3));
    ctx.lineTo(halfL * 1.05, 0);
    ctx.lineTo(halfL * 0.48, tearW * 1.18 + jag(4));
    ctx.lineTo(-halfL * 0.04, tearW * 1.04 + jag(5));
    ctx.lineTo(-halfL * 0.56, tearW * 1.12 + jag(6));
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#180205';
    ctx.strokeStyle = clot > 0.7 ? 'rgba(180, 96, 36, 0.7)' : 'rgba(255, 62, 66, 0.82)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(-halfL, 0);
    ctx.lineTo(-halfL * 0.52, -tearW * 0.84 + jag(1));
    ctx.lineTo(-halfL * 0.06, -tearW * 0.68 + jag(2));
    ctx.lineTo(halfL * 0.46, -tearW * 0.88 + jag(3));
    ctx.lineTo(halfL, 0);
    ctx.lineTo(halfL * 0.46, tearW * 0.84 + jag(4));
    ctx.lineTo(-halfL * 0.04, tearW * 0.72 + jag(5));
    ctx.lineTo(-halfL * 0.54, tearW * 0.76 + jag(6));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (clot < 0.85) {
      const poolA = (1 - clot / 0.85) * (0.55 + bleed * 0.45);
      ctx.fillStyle = `rgba(210, 18, 28, ${poolA})`;
      ctx.beginPath();
      ctx.ellipse(0, tearW * 0.14, halfL * 0.68, Math.max(1.4, tearW * 0.48), 0, 0, TWO_PI);
      ctx.fill();
    }

    if (clot > 0.05) {
      const sealA = clamp(clot * 0.95, 0, 0.95);
      ctx.strokeStyle = `rgba(255, 214, 96, ${sealA * 0.82})`;
      ctx.lineWidth = 1.1;
      const stitches = 4 + ((clot * 4) | 0);
      for (let k = 0; k < stitches; k++) {
        const u = (k + 0.5) / stitches;
        const sx = lerp(-halfL * 0.74, halfL * 0.74, u);
        const tilt = ((k % 2 === 0) ? 1 : -1) * 2.6;
        const sy = Math.max(2.2, tearW * 0.95);
        ctx.beginPath();
        ctx.moveTo(sx - tilt, -sy);
        ctx.lineTo(sx + tilt, sy);
        ctx.stroke();
      }
    }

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

  // Per-Lobe floating dark-glass inspector tooltip
  drawLobeInspector(ctx, lobes, lobeIdx, organs, nOrgans, wx, wy) {
    const o = lobeIdx * STRIDE_LOBE;
    const o2 = clamp(lobes[o + 4] || 0, 0, 1);
    const bVol = clamp(lobes[o + 5] || 0, 0, 1);
    const pressure = Math.round(lobes[o + 12] || 0);
    const tempC = Number.isFinite(lobes[o + 13]) && lobes[o + 13] > 1 ? lobes[o + 13] : 37.0;
    const health = clamp(lobes[o + 14] ?? 1, 0, 1);
    const deathCause = Math.round(lobes[o + 15] || 0);

    let hasActiveWound = false;
    for (let i = 0; i < nOrgans; i++) {
      const oo = i * STRIDE_ORGAN;
      if (Math.round(organs[oo + 3]) === ORG_WOUND && Math.round(organs[oo + 4]) === lobeIdx && organs[oo + 6] < 0.85) {
        hasActiveWound = true;
        break;
      }
    }

    let badge = 'ALIVE';
    let badgeBg = 'rgba(56, 242, 156, 0.2)';
    let badgeFg = '#6effba';
    if (deathCause > 0) {
      badge = `DEAD: ${deathCauseLabel(deathCause)}`;
      badgeBg = 'rgba(255, 53, 71, 0.28)';
      badgeFg = '#ff9ea7';
    } else if (hasActiveWound || bVol < 0.55) {
      badge = 'BLEEDING';
      badgeBg = 'rgba(255, 58, 72, 0.24)';
      badgeFg = '#ff8590';
    } else if (tempC > 38.6) {
      badge = 'FEVER';
      badgeBg = 'rgba(255, 134, 42, 0.24)';
      badgeFg = '#ffbe70';
    } else if (tempC < 35.0) {
      badge = 'COLD';
      badgeBg = 'rgba(116, 178, 255, 0.24)';
      badgeFg = '#a6d2ff';
    } else if (o2 < 0.45) {
      badge = 'HYPOXIA';
      badgeBg = 'rgba(148, 72, 224, 0.26)';
      badgeFg = '#d7adff';
    }

    const cardW = 196;
    const cardH = 74;
    let tx = wx + 22;
    let ty = wy + 22;
    if (tx + cardW > WORLD_W - 14) tx = wx - cardW - 18;
    if (ty + cardH > WORLD_H - 76) ty = wy - cardH - 18;
    tx = clamp(tx, 14, WORLD_W - cardW - 14);
    ty = clamp(ty, 58, WORLD_H - cardH - 70);

    ctx.save();
    ctx.translate(tx, ty);
    ctx.fillStyle = 'rgba(14, 4, 8, 0.88)';
    ctx.strokeStyle = deathCause > 0 ? 'rgba(255, 76, 94, 0.55)' : 'rgba(255, 152, 138, 0.34)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(0, 0, cardW, cardH, 10);
    ctx.fill();
    ctx.stroke();

    // Header: LOBE #i + status pill
    ctx.font = '700 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffe9e4';
    ctx.fillText(`LOBE #${lobeIdx}`, 10, 15);

    ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    const bw = Math.min(116, ctx.measureText(badge).width + 12);
    ctx.fillStyle = badgeBg;
    ctx.beginPath();
    ctx.roundRect(cardW - bw - 8, 7, bw, 16, 8);
    ctx.fill();
    ctx.fillStyle = badgeFg;
    ctx.fillText(badge, cardW - bw - 2, 15.5);

    // Divider
    ctx.fillStyle = 'rgba(255, 200, 190, 0.12)';
    ctx.fillRect(10, 28, cardW - 20, 1);

    // Tabular vitals
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#c59e98';
    ctx.fillText(`HP ${Math.round(health * 100)}%`, 10, 44);
    ctx.fillText(`BP ${pressure} mmHg`, 86, 44);
    ctx.fillText(`VOL ${Math.round(bVol * 100)}%`, 10, 61);
    ctx.fillText(`O₂ ${Math.round(o2 * 100)}%`, 76, 61);
    ctx.fillStyle = tempC > 38.6 ? '#ff9d54' : (tempC < 35.0 ? '#94cbff' : '#e6d3cf');
    ctx.fillText(`${tempC.toFixed(1)}°C`, 136, 61);
    ctx.restore();
  }

  drawThemBadge(ctx, bounds, time) {
    const x = bounds.minX - 6;
    const y = bounds.maxY + 34;
    const pulse = 0.78 + 0.22 * Math.sin(time * 2.2);

    ctx.save();
    ctx.translate(x, y);
    ctx.font = '600 12.5px ui-sans-serif, system-ui, -apple-system, sans-serif';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = 'rgba(18, 4, 6, 0.56)';
    ctx.strokeStyle = 'rgba(255, 116, 98, 0.2)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(0, -12, 66, 24, 12);
    ctx.fill();
    ctx.stroke();

    const dg = ctx.createRadialGradient(12, 0, 0, 12, 0, 7);
    dg.addColorStop(0, `rgba(255, 112, 92, ${pulse})`);
    dg.addColorStop(0.45, `rgba(235, 36, 42, ${pulse * 0.9})`);
    dg.addColorStop(1, 'rgba(200, 20, 20, 0)');
    ctx.fillStyle = dg;
    ctx.beginPath();
    ctx.arc(12, 0, 7, 0, TWO_PI);
    ctx.fill();

    ctx.fillStyle = '#ff4442';
    ctx.beginPath();
    ctx.arc(12, 0, 3.2, 0, TWO_PI);
    ctx.fill();

    ctx.fillStyle = 'rgba(246, 232, 226, 0.86)';
    ctx.fillText('Them', 22, 0.5);
    ctx.restore();
  }

  drawReticle(ctx, x, y, tool, down, time) {
    ctx.save();
    ctx.translate(x, y);
    const press = down ? 0.86 : 1.0;
    ctx.scale(press, press);

    if (tool === TOOL_SCALPEL) {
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
    }

    ctx.restore();
  }
}

// =============================================================================
// App Controller & UI Wiring (guarded for Node unit testing)
// =============================================================================
function bootBrowser() {
  const el = (id) => document.getElementById(id);

  const ui = {
    stage: el('stage'),
    brandOrb: el('brand-orb'),
    ekgBox: el('ekg-box'),
    ekgCanvas: el('ekg-canvas'),
    valBpm: el('val-bpm'),
    valBp: el('val-bp'),
    valO2: el('val-o2'),
    valBlood: el('val-blood'),
    valTemp: el('val-temp'),
    valAlive: el('val-alive'),
    chipTemp: el('chip-temp'),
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
    btnCubeAdd: el('btn-cube-add'),
    btnCubeRemove: el('btn-cube-remove'),
    btnRew: el('btn-rew'),
    scrubSlider: el('scrub-slider'),
    scrubTick: el('scrub-tick'),
    scrubSnaps: el('scrub-snaps'),
    deathBanner: el('death-banner'),
    deathCause: el('death-cause'),
    btnDeathRewind: el('btn-death-rewind'),
    btnDeathRevive: el('btn-death-revive'),
    legend: el('legend'),
    legendToggle: el('legend-toggle'),
    legendChevron: el('legend-chevron'),
    toast: el('toast'),
    statusOverlay: el('status-overlay'),
    statusSpinner: el('status-spinner'),
    statusTitle: el('status-title'),
    statusBody: el('status-body'),
    statusCmd: el('status-cmd'),
    statusErr: el('status-err'),
  };

  const state = {
    tool: TOOL_SCALPEL,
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
  };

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
  renderer.resize();
  window.addEventListener('resize', () => renderer.resize());

  let sim = null;

  function setActiveTool(t) {
    state.tool = t;
    document.querySelectorAll('.btn.tool').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.tool) === t);
    });
  }

  function syncPresetActive(count) {
    state.creatureCount = count;
    document.querySelectorAll('.btn.count-btn[data-count]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.count) === count);
    });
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
    ui.btnPlay.textContent = state.playing ? 'Pause' : 'Play';
    ui.btnPlay.classList.toggle('active', !state.playing);
  }

  function doAddCube(wx = -1, wy = -1) {
    if (!sim) return TOOL_RES_NONE;
    const res = sim.addCube(wx, wy);
    if (res === TOOL_RES_OK) {
      sim.pullFrame();
      syncPresetActive(sim.nLobes);
      const tx = wx >= 0 ? wx : renderer._hull.bounds.cx;
      const ty = wy >= 0 ? wy : renderer._hull.bounds.cy;
      renderer.fx.addRipple(tx, ty, 'rgba(56, 242, 156, 0.92)', 90, 0.56, 3.0);
      showToast(`Grafted cube (${sim.nLobes}/${MAX_LOBES})`, 1400);
      updateHud(sim, 60);
    } else if (res === TOOL_RES_BLOCKED) {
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
      showToast(`Severed cube (${sim.nLobes} left)`, 1400);
      updateHud(sim, 60);
    } else if (res === TOOL_RES_BLOCKED) {
      if (wx >= 0 && wy >= 0) {
        renderer.fx.addRipple(wx, wy, 'rgba(255, 200, 72, 0.85)', 52, 0.4, 2.4);
      }
      showToast('Cannot sever the last remaining cube!', 1900);
    }
    return res;
  }

  function triggerTool(wx, wy, isDrag) {
    if (!sim) return;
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
        state.prevCutX = wx;
        state.prevCutY = wy;
      } else {
        state.prevCutX = wx;
        state.prevCutY = wy;
        state.hasCutStart = true;
        renderer.fx.addSlash(wx, wy);
        renderer.fx.addRipple(wx, wy, 'rgba(255, 76, 86, 0.85)', 36, 0.34, 2.2);
        res = sim.applyTool(TOOL_SCALPEL, wx, wy);
      }
    } else if (state.tool === TOOL_BACTERIA) {
      if (isDrag && now - state.lastApplyAt < 90 && Math.hypot(wx - state.lastApplyX, wy - state.lastApplyY) < 18) return;
      res = sim.applyTool(TOOL_BACTERIA, wx, wy) >>> 0;
      if (res === TOOL_RES_BLOCKED) {
        renderer.fx.addRipple(wx, wy, 'rgba(255, 226, 188, 0.82)', 32, 0.34, 2.1);
        showToast('Skin intact — slice an open cut first!', 1800);
      } else if (res === TOOL_RES_OK) {
        renderer.fx.addRipple(wx, wy, 'rgba(136, 255, 60, 0.88)', 44, 0.46, 2.2);
      } else {
        renderer.fx.addRipple(wx, wy, 'rgba(136, 255, 60, 0.45)', 28, 0.32, 1.6);
      }
    } else if (state.tool === TOOL_BREATH) {
      if (isDrag) return;
      renderer.fx.addRipple(wx, wy, 'rgba(89, 227, 245, 0.88)', 64, 0.56, 2.4);
      res = sim.applyTool(TOOL_BREATH, wx, wy);
    } else if (state.tool === TOOL_SURGE) {
      if (isDrag && now - state.lastApplyAt < 220) return;
      renderer.fx.addRipple(wx, wy, 'rgba(245, 200, 82, 0.92)', 92, 0.6, 3.0);
      res = sim.applyTool(TOOL_SURGE, wx, wy);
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
  document.querySelectorAll('.btn.count-btn[data-count]').forEach((b) => {
    b.addEventListener('click', () => setCreatureCount(Number(b.dataset.count)));
  });
  if (ui.btnCubeAdd) ui.btnCubeAdd.addEventListener('click', () => doAddCube(-1, -1));
  if (ui.btnCubeRemove) ui.btnCubeRemove.addEventListener('click', () => doRemoveCube(-1, -1));

  ui.xraySlider.addEventListener('input', () => {
    const pct = Number(ui.xraySlider.value);
    state.skinOpacity = pct / 100;
    ui.xrayVal.textContent = `${pct}%`;
  });

  ui.btnPlay.addEventListener('click', () => togglePlay());
  ui.btnSpeed.addEventListener('click', () => {
    state.speedIdx = (state.speedIdx + 1) % state.speeds.length;
    ui.btnSpeed.textContent = `${state.speeds[state.speedIdx]}x`;
  });
  ui.btnReset.addEventListener('click', () => setCreatureCount(sim ? sim.nLobes || state.creatureCount : state.creatureCount));
  ui.btnRew.addEventListener('click', () => {
    if (!sim) return;
    sim.rewindOne();
    sim.pullFrame();
    updateHud(sim, 60);
  });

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
  window.addEventListener('pointerup', () => {
    state.scrubbing = false;
    state.pointerDown = false;
    state.hasCutStart = false;
  });

  ui.legendToggle.addEventListener('click', () => {
    const collapsed = ui.legend.classList.toggle('collapsed');
    ui.legendChevron.textContent = collapsed ? '▸' : '▾';
  });

  ui.stage.addEventListener('pointerenter', () => { state.pointerInCanvas = true; });
  ui.stage.addEventListener('pointerleave', () => {
    state.pointerInCanvas = false;
    state.pointerDown = false;
    state.hasCutStart = false;
  });
  ui.stage.addEventListener('pointermove', (ev) => {
    const [wx, wy] = renderer.clientToWorld(ev.clientX, ev.clientY);
    state.cursorX = wx;
    state.cursorY = wy;
    state.pointerInCanvas = true;
    if (sim) sim.setCursor(wx, wy);
    if (state.pointerDown) triggerTool(wx, wy, true);
  });
  ui.stage.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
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
    if (ev.key === '1') setActiveTool(TOOL_SCALPEL);
    else if (ev.key === '2') setActiveTool(TOOL_BACTERIA);
    else if (ev.key === '3') setActiveTool(TOOL_BREATH);
    else if (ev.key === '4') setActiveTool(TOOL_SURGE);
    else if (ev.key === '5') setActiveTool(TOOL_GRAFT);
    else if (ev.key === '6') setActiveTool(TOOL_SEVER);
    else if (ev.code === 'Space') {
      ev.preventDefault();
      togglePlay();
    } else if (ev.key === 'r' || ev.key === 'R') {
      if (!sim) return;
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
    const aliveLobes = Math.round(t[27] ?? s.nLobes);
    const deadLobes = Math.round(t[28] ?? 0);
    const totalLobes = Math.max(s.nLobes, aliveLobes + deadLobes);
    const orgDeathCause = Math.round(t[29] || 0);
    const isFlatline = orgDeathCause > 0;

    ui.valBpm.textContent = isFlatline ? '0' : String(bpm);
    ui.valBpm.classList.toggle('flatline', isFlatline);
    ui.ekgBox.classList.toggle('flatline', isFlatline);
    ui.brandOrb.classList.toggle('flatline', isFlatline);

    ui.valBp.textContent = `${avgBp}`;
    ui.valO2.textContent = `${Math.round(avgO2 * 100)}%`;
    ui.valBlood.textContent = `${Math.round(avgBlood * 100)}%`;
    ui.valTemp.textContent = `${avgTemp.toFixed(1)}°`;
    ui.valAlive.textContent = `${aliveLobes}/${totalLobes}`;

    ui.chipTemp.classList.toggle('fever', avgTemp > 38.6);
    ui.chipTemp.classList.toggle('cold', avgTemp < 35.0);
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

  async function boot() {
    try {
      sim = await BloodstreamWasm.load('./bloodstream.wasm');
      sim.open(0x7468656dn, state.creatureCount);
      sim.setCursor(state.cursorX, state.cursorY);
      sim.pullFrame();
      updateHud(sim, 60);

      ui.statusOverlay.classList.add('hidden');

      let lastTime = performance.now();
      let accum = 0;
      let fpsFrames = 0;
      let fpsAccum = 0;
      let fps = 60;
      const FIXED_DT = 1 / 60;

      function frame(now) {
        const dt = Math.min((now - lastTime) * 0.001, 0.05);
        lastTime = now;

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
            sim.step(steps);
            sim.pullFrame();
            ekg.push(sim.telemetry[6] || 0);
          }
          if (state.pointerDown && (state.tool === TOOL_BACTERIA || state.tool === TOOL_SURGE)) {
            triggerTool(state.cursorX, state.cursorY, true);
          }
        } else if (sim) {
          renderer.fx.update(0);
        }

        const timeS = now * 0.001;
        renderer.updateAmbient(dt, sim, timeS);
        renderer.render(sim, state, timeS);
        ekg.draw(sim.telemetry[2] || 0.85, sim.telemetry[4] || 0, (sim.telemetry[29] || 0) > 0);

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
  TOOL_SCALPEL,
  TOOL_BACTERIA,
  TOOL_BREATH,
  TOOL_SURGE,
  TOOL_GRAFT,
  TOOL_SEVER,
  DEATH_CAUSES,
  spawnBounceScale,
  buildMarchingSquaresHull,
  HullCache,
  chaikinClosed,
  computeOpenGraftSlots,
  findHoveredLobe,
  splitQuadSub,
  SpraySystem,
  EkgScope,
  BloodstreamRenderer,
};
