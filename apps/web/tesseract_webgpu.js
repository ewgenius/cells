// Tesseract 4D — Pure core-spec WebGPU whole-space 4D universe renderer
// Features:
//   - Exact SO(4) observer transform (cam_ql, cam_qr, observerW) across every pass
//   - Surreal S^3 cosmic aurora sky & multi-scale twinkling starfield
//   - Exact 4D Hopf fibration aurora (48 linked Villarceau circles on 4 nested Hopf tori)
//   - 4D Hyper-Cathedral lattice (floor 3D-volume grid + 32 giant outer hyper-ribs + W-slice cube)
//   - Subtle obsidian reflective floor grounding veil with W-tinted glow rings
//   - Crystalline Fresnel PBR oriented 3D cross-section solid pass
//   - 3-frame Phase Echo ring buffer for ethereal prismatic motion trails on dynamic bodies
//   - Iridescent polytope faces, dual-layer radiant beams, obsidian-gold monoliths, star-burst nodes
//   - Glowing plasma coil 4D spring tethers

import {
  BODY4_STRIDE,
  SPRING4_STRIDE,
  SLICE_VERT_STRIDE,
  SHAPE_TESSERACT,
  SHAPE_HYPERSPHERE,
  SHAPE_ORTHOPLEX,
  SHAPE_SIMPLEX,
  SHAPE_CELL24,
  ROLE_MONOLITH,
  VIEW_MODE_BOTH,
  VIEW_MODE_PROJ,
  VIEW_MODE_SLICE,
} from './tesseract_constants.js';

// Uniform layout: 60 floats = 240 bytes (16-byte aligned)
// [0..15]  vp        (mat4x4<f32>)
// [16..31] ivp       (mat4x4<f32>)
// [32..35] cam_time  (camPos.xyz, time)
// [36..39] hyper_p   (camW, wSlice, wBound, viewMode)
// [40..43] counts_p  (selectedEntityId, bodyCount, springCount, sliceVertCount)
// [44..47] view_p    (viewportW, viewportH, invW, invH)
// [48..51] cam_ql    (vec4<f32> left quaternion of 4D observer camera rotor)
// [52..55] cam_qr    (vec4<f32> right quaternion of 4D observer camera rotor)
// [56..59] space_p   (observerW, showLattice, showHopf, showEchoes)
const UNIFORM_FLOATS = 60;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;
const MIN_BUFFER_FLOATS = 64;
const ECHO_SLOT_COUNT = 3;
const ECHO_CAPTURE_INTERVAL = 4;

const ALPHA_BLEND = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

const ADDITIVE_BLEND = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
};

function nextPow2(n) {
  let v = Math.max(n | 0, MIN_BUFFER_FLOATS);
  v -= 1;
  v |= v >> 1;
  v |= v >> 2;
  v |= v >> 4;
  v |= v >> 8;
  v |= v >> 16;
  return v + 1;
}

function finiteOr(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function makeStorageSlot(device, label) {
  const floats = MIN_BUFFER_FLOATS;
  const buffer = device.createBuffer({
    label,
    size: floats * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  return { label, floats, buffer };
}

function ensureStorageSlot(device, slot, neededFloats) {
  if (neededFloats <= slot.floats) return false;
  const nextFloats = nextPow2(neededFloats);
  const prev = slot.buffer;
  slot.buffer = device.createBuffer({
    label: slot.label,
    size: nextFloats * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  slot.floats = nextFloats;
  if (prev && typeof prev.destroy === 'function') prev.destroy();
  return true;
}

function writeFloatSlice(device, slot, arr, neededFloats) {
  if (!arr || neededFloats <= 0) return;
  const available = Math.min(neededFloats, arr.length);
  if (available <= 0) return;
  device.queue.writeBuffer(slot.buffer, 0, arr.buffer, arr.byteOffset, available * 4);
}

// ── Procedural 4D Regular Polytopes ──────────────────────────────────────────

function distSq4(a, b) {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  const dw = a[3] - b[3];
  return dx * dx + dy * dy + dz * dz + dw * dw;
}

function buildTesseract() {
  const verts = [];
  for (let i = 0; i < 16; i++) {
    verts.push([
      (i & 1) ? 1 : -1,
      (i & 2) ? 1 : -1,
      (i & 4) ? 1 : -1,
      (i & 8) ? 1 : -1,
    ]);
  }
  const edges = [];
  for (let i = 0; i < 16; i++) {
    for (let b = 0; b < 4; b++) {
      const j = i ^ (1 << b);
      if (j > i) edges.push([i, j]);
    }
  }
  const faces = [];
  for (let a1 = 0; a1 < 4; a1++) {
    for (let a2 = a1 + 1; a2 < 4; a2++) {
      const fixed = [];
      for (let k = 0; k < 4; k++) {
        if (k !== a1 && k !== a2) fixed.push(k);
      }
      const f1 = fixed[0];
      const f2 = fixed[1];
      for (let s1 = 0; s1 < 2; s1++) {
        for (let s2 = 0; s2 < 2; s2++) {
          const base = (s1 << f1) | (s2 << f2);
          const v0 = base;
          const v1 = base | (1 << a1);
          const v2 = base | (1 << a1) | (1 << a2);
          const v3 = base | (1 << a2);
          faces.push([v0, v1, v2], [v0, v2, v3]);
        }
      }
    }
  }
  return { verts, edges, faces };
}

function buildHypersphere() {
  const planes = [
    [[1, 0, 0, 0], [0, 1, 0, 0]],
    [[1, 0, 0, 0], [0, 0, 1, 0]],
    [[0, 1, 0, 0], [0, 0, 1, 0]],
    [[1, 0, 0, 0], [0, 0, 0, 1]],
    [[0, 1, 0, 0], [0, 0, 0, 1]],
    [[0, 0, 1, 0], [0, 0, 0, 1]],
    [[1, 0, 0, 0], [0, Math.SQRT1_2, 0, Math.SQRT1_2]],
    [[0, 1, 0, 0], [0, 0, Math.SQRT1_2, Math.SQRT1_2]],
    [[0, 0, 1, 0], [Math.SQRT1_2, 0, 0, Math.SQRT1_2]],
    [[1, 0, 0, 0], [0, -Math.SQRT1_2, 0, Math.SQRT1_2]],
    [[0, 1, 0, 0], [0, 0, -Math.SQRT1_2, Math.SQRT1_2]],
    [[0, 0, 1, 0], [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]],
  ];
  const segs = 36;
  const verts = [];
  const edges = [];

  const nodeVerts = [
    [1, 0, 0, 0], [-1, 0, 0, 0],
    [0, 1, 0, 0], [0, -1, 0, 0],
    [0, 0, 1, 0], [0, 0, -1, 0],
    [0, 0, 0, 1], [0, 0, 0, -1],
  ];
  for (let i = 0; i < 16; i++) {
    nodeVerts.push([
      (i & 1) ? 0.5 : -0.5,
      (i & 2) ? 0.5 : -0.5,
      (i & 4) ? 0.5 : -0.5,
      (i & 8) ? 0.5 : -0.5,
    ]);
  }

  for (let p = 0; p < planes.length; p++) {
    const u = planes[p][0];
    const v = planes[p][1];
    const start = verts.length;
    for (let s = 0; s < segs; s++) {
      const ang = (s / segs) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      verts.push([
        u[0] * ca + v[0] * sa,
        u[1] * ca + v[1] * sa,
        u[2] * ca + v[2] * sa,
        u[3] * ca + v[3] * sa,
      ]);
      edges.push([start + s, start + ((s + 1) % segs)]);
    }
  }
  return { verts, nodeVerts, edges, faces: [] };
}

function buildOrthoplex() {
  const verts = [
    [1, 0, 0, 0], [-1, 0, 0, 0],
    [0, 1, 0, 0], [0, -1, 0, 0],
    [0, 0, 1, 0], [0, 0, -1, 0],
    [0, 0, 0, 1], [0, 0, 0, -1],
  ];
  const edges = [];
  for (let i = 0; i < 8; i++) {
    for (let j = i + 1; j < 8; j++) {
      if ((i >> 1) !== (j >> 1)) edges.push([i, j]);
    }
  }
  const faces = [];
  for (let a = 0; a < 4; a++) {
    for (let b = a + 1; b < 4; b++) {
      for (let c = b + 1; c < 4; c++) {
        for (let sa = 0; sa < 2; sa++) {
          for (let sb = 0; sb < 2; sb++) {
            for (let sc = 0; sc < 2; sc++) {
              faces.push([a * 2 + sa, b * 2 + sb, c * 2 + sc]);
            }
          }
        }
      }
    }
  }
  return { verts, edges, faces };
}

function buildSimplex() {
  const invSqrt5 = 1 / Math.sqrt(5);
  const raw = [
    [1, 1, 1, -invSqrt5],
    [1, -1, -1, -invSqrt5],
    [-1, 1, -1, -invSqrt5],
    [-1, -1, 1, -invSqrt5],
    [0, 0, 0, 4 * invSqrt5],
  ];
  const r = Math.hypot(raw[0][0], raw[0][1], raw[0][2], raw[0][3]);
  const verts = raw.map((v) => [v[0] / r, v[1] / r, v[2] / r, v[3] / r]);
  const edges = [];
  for (let i = 0; i < 5; i++) {
    for (let j = i + 1; j < 5; j++) edges.push([i, j]);
  }
  const faces = [];
  for (let i = 0; i < 5; i++) {
    for (let j = i + 1; j < 5; j++) {
      for (let k = j + 1; k < 5; k++) faces.push([i, j, k]);
    }
  }
  return { verts, edges, faces };
}

function buildCell24() {
  const verts = [];
  const s = Math.SQRT1_2;
  for (let a = 0; a < 4; a++) {
    for (let b = a + 1; b < 4; b++) {
      for (let sa = -1; sa <= 1; sa += 2) {
        for (let sb = -1; sb <= 1; sb += 2) {
          const v = [0, 0, 0, 0];
          v[a] = sa * s;
          v[b] = sb * s;
          verts.push(v);
        }
      }
    }
  }
  const adj = Array.from({ length: verts.length }, () => []);
  const edges = [];
  for (let i = 0; i < verts.length; i++) {
    for (let j = i + 1; j < verts.length; j++) {
      if (Math.abs(distSq4(verts[i], verts[j]) - 1.0) < 0.02) {
        edges.push([i, j]);
        adj[i].push(j);
        adj[j].push(i);
      }
    }
  }
  const faces = [];
  for (let i = 0; i < verts.length; i++) {
    for (let a = 0; a < adj[i].length; a++) {
      const j = adj[i][a];
      if (j <= i) continue;
      for (let b = a + 1; b < adj[i].length; b++) {
        const k = adj[i][b];
        if (k <= j) continue;
        if (Math.abs(distSq4(verts[j], verts[k]) - 1.0) < 0.02) {
          faces.push([i, j, k]);
        }
      }
    }
  }
  return { verts, edges, faces };
}

// ── Exact 4D Hopf Fibration (48 linked Villarceau circles on S^3) ────────────

function buildHopfFibrationBuffer(device) {
  const etas = [0.42, 0.72, 1.02, 1.26];
  const circlesPerTorus = 12;
  const segsPerCircle = 32;
  const radius = 6.2;
  const cy = 1.7;

  const segCount = etas.length * circlesPerTorus * segsPerCircle;
  // 12 floats per segment: [ax, ay, az, aw, bx, by, bz, bw, torusNorm, fiberNorm, segT, eta]
  const data = new Float32Array(segCount * 12);
  let ptr = 0;

  const hopfPt = (eta, psi, t) => {
    const se = Math.sin(eta);
    const ce = Math.cos(eta);
    // Exact Hopf fiber in C^2: z1 = sin(eta)*e^{i(t+psi)}, z2 = cos(eta)*e^{it}
    // Mapped with vertical Y axis tilted gracefully around the Hyper-Cathedral
    const x = Math.cos(t + psi) * se * radius;
    const z = Math.sin(t + psi) * se * radius;
    const y = Math.cos(t) * ce * radius + cy;
    const w = Math.sin(t) * ce * radius * 0.62;
    return [x, y, z, w];
  };

  for (let ti = 0; ti < etas.length; ti++) {
    const eta = etas[ti];
    const tNorm = ti / Math.max(1, etas.length - 1);
    for (let ci = 0; ci < circlesPerTorus; ci++) {
      const fNorm = ci / circlesPerTorus;
      const psi = (fNorm + ti * 0.041666) * Math.PI * 2;
      for (let si = 0; si < segsPerCircle; si++) {
        const t0 = (si / segsPerCircle) * Math.PI * 2;
        const t1 = ((si + 1) / segsPerCircle) * Math.PI * 2;
        const a = hopfPt(eta, psi, t0);
        const b = hopfPt(eta, psi, t1);
        data[ptr++] = a[0]; data[ptr++] = a[1]; data[ptr++] = a[2]; data[ptr++] = a[3];
        data[ptr++] = b[0]; data[ptr++] = b[1]; data[ptr++] = b[2]; data[ptr++] = b[3];
        data[ptr++] = tNorm;
        data[ptr++] = fNorm;
        data[ptr++] = si / segsPerCircle;
        data[ptr++] = eta;
      }
    }
  }

  const buffer = device.createBuffer({
    label: 'tess-hopf-segs',
    size: data.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(buffer, 0, data);
  return { buffer, segCount };
}

// ── 4D Hyper-Cathedral Lattice (floor volume + 32 hyper-ribs + W-slice cube) ─

function buildLatticeBuffer(device) {
  const segs = [];
  // kind: 0 = floor volume lattice, 1 = outer hyper-cathedral rib/pillar, 2 = w_slice cube (offset by wSlice in WGSL)
  const pushSubdivided = (a, b, kind, widthPx, alphaBase, subdiv = 4) => {
    for (let i = 0; i < subdiv; i++) {
      const t0 = i / subdiv;
      const t1 = (i + 1) / subdiv;
      segs.push(
        a[0] + (b[0] - a[0]) * t0,
        a[1] + (b[1] - a[1]) * t0,
        a[2] + (b[2] - a[2]) * t0,
        a[3] + (b[3] - a[3]) * t0,
        a[0] + (b[0] - a[0]) * t1,
        a[1] + (b[1] - a[1]) * t1,
        a[2] + (b[2] - a[2]) * t1,
        a[3] + (b[3] - a[3]) * t1,
        kind,
        (t0 + t1) * 0.5,
        alphaBase,
        widthPx,
      );
    }
  };

  // Floor 3D-volume lattice (y = 0): x,z in {-4,-2,0,2,4}, w in {-2,-1,0,1,2}
  const xzVals = [-4, -2, 0, 2, 4];
  const wVals = [-2, -1, 0, 1, 2];
  for (const w of wVals) {
    const isCenterW = w === 0;
    const al = isCenterW ? 0.58 : 0.34;
    const wp = isCenterW ? 2.2 : 1.5;
    for (const z of xzVals) {
      pushSubdivided([-4, 0, z, w], [4, 0, z, w], 0, wp, al, 4);
    }
    for (const x of xzVals) {
      pushSubdivided([x, 0, -4, w], [x, 0, 4, w], 0, wp, al, 4);
    }
  }
  // W-connecting floor struts across every (x, z)
  for (const x of xzVals) {
    for (const z of xzVals) {
      const isCorner = Math.abs(x) === 4 && Math.abs(z) === 4;
      pushSubdivided([x, 0, z, -2], [x, 0, z, 2], 0, isCorner ? 2.1 : 1.35, isCorner ? 0.48 : 0.25, 4);
    }
  }

  // Giant outer 4D Hyper-Cathedral frame: 16 corners, 32 ribs/pillars/W-struts
  const ox = [-4.5, 4.5];
  const oy = [0.0, 4.2];
  const oz = [-4.5, 4.5];
  const ow = [-2.4, 2.4];
  const corners = [];
  for (let i = 0; i < 16; i++) {
    corners.push([
      ox[(i & 1) ? 1 : 0],
      oy[(i & 2) ? 1 : 0],
      oz[(i & 4) ? 1 : 0],
      ow[(i & 8) ? 1 : 0],
    ]);
  }
  for (let i = 0; i < 16; i++) {
    for (let bit = 0; bit < 4; bit++) {
      const j = i ^ (1 << bit);
      if (j > i) {
        const isWStrut = bit === 3;
        pushSubdivided(corners[i], corners[j], 1, isWStrut ? 3.2 : 2.9, isWStrut ? 0.68 : 0.60, 4);
      }
    }
  }

  // Luminous golden-violet w_slice reference cube (offset by u.hyper_p.y in WGSL)
  const sx = [-3.2, 3.2];
  const sy = [0.05, 3.6];
  const sz = [-3.2, 3.2];
  const sc = [];
  for (let i = 0; i < 8; i++) {
    sc.push([
      sx[(i & 1) ? 1 : 0],
      sy[(i & 2) ? 1 : 0],
      sz[(i & 4) ? 1 : 0],
      0.0,
    ]);
  }
  for (let i = 0; i < 8; i++) {
    for (let bit = 0; bit < 3; bit++) {
      const j = i ^ (1 << bit);
      if (j > i) {
        pushSubdivided(sc[i], sc[j], 2, 2.8, 0.72, 3);
      }
    }
  }

  const data = new Float32Array(segs);
  const segCount = Math.floor(segs.length / 12);
  const buffer = device.createBuffer({
    label: 'tess-lattice-segs',
    size: data.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(buffer, 0, data);
  return { buffer, segCount };
}

function packShapeBuffers(device, shapeId, poly) {
  const nodeList = poly.nodeVerts || poly.verts;
  const nodeFloats = new Float32Array(Math.max(nodeList.length * 4, 4));
  for (let i = 0; i < nodeList.length; i++) {
    const v = nodeList[i];
    nodeFloats[i * 4] = v[0];
    nodeFloats[i * 4 + 1] = v[1];
    nodeFloats[i * 4 + 2] = v[2];
    nodeFloats[i * 4 + 3] = v[3];
  }

  const edgeFloats = new Float32Array(Math.max(poly.edges.length * 8, 8));
  for (let i = 0; i < poly.edges.length; i++) {
    const a = poly.verts[poly.edges[i][0]];
    const b = poly.verts[poly.edges[i][1]];
    const o = i * 8;
    edgeFloats[o] = a[0];
    edgeFloats[o + 1] = a[1];
    edgeFloats[o + 2] = a[2];
    edgeFloats[o + 3] = a[3];
    edgeFloats[o + 4] = b[0];
    edgeFloats[o + 5] = b[1];
    edgeFloats[o + 6] = b[2];
    edgeFloats[o + 7] = b[3];
  }

  const faceFloats = new Float32Array(Math.max(poly.faces.length * 12, 12));
  for (let i = 0; i < poly.faces.length; i++) {
    const tri = poly.faces[i];
    const o = i * 12;
    for (let c = 0; c < 3; c++) {
      const v = poly.verts[tri[c]];
      faceFloats[o + c * 4] = v[0];
      faceFloats[o + c * 4 + 1] = v[1];
      faceFloats[o + c * 4 + 2] = v[2];
      faceFloats[o + c * 4 + 3] = v[3];
    }
  }

  const cfgBuf = device.createBuffer({
    label: `tess-shape-cfg-${shapeId}`,
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(cfgBuf, 0, new Int32Array([shapeId, poly.edges.length, poly.faces.length, nodeList.length]));

  const mkStorage = (label, data) => {
    const buf = device.createBuffer({
      label,
      size: data.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(buf, 0, data);
    return buf;
  };

  return {
    shapeId,
    nodeCount: nodeList.length,
    edgeCount: poly.edges.length,
    faceTriCount: poly.faces.length,
    cfgBuf,
    nodeBuf: mkStorage(`tess-nodes-${shapeId}`, nodeFloats),
    edgeBuf: mkStorage(`tess-edges-${shapeId}`, edgeFloats),
    faceBuf: mkStorage(`tess-faces-${shapeId}`, faceFloats),
  };
}

// ── WGSL Shaders (strictly zero W3C WGSL reserved words!) ────────────────────

const COMMON_WGSL = /* wgsl */ `
struct SceneUniforms {
  vp: mat4x4<f32>,
  ivp: mat4x4<f32>,
  cam_time: vec4<f32>,
  hyper_p: vec4<f32>,
  counts_p: vec4<f32>,
  view_p: vec4<f32>,
  cam_ql: vec4<f32>,
  cam_qr: vec4<f32>,
  space_p: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: SceneUniforms;

fn qsafe_norm4(q: vec4<f32>) -> vec4<f32> {
  let qlen = length(q);
  if (qlen < 1e-5) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }
  return q / qlen;
}

fn qmul4(a: vec4<f32>, b: vec4<f32>) -> vec4<f32> {
  return vec4<f32>(
    a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z
  );
}

fn qconj4(q: vec4<f32>) -> vec4<f32> {
  return vec4<f32>(-q.x, -q.y, -q.z, q.w);
}

fn rot4_dq(v: vec4<f32>, ql: vec4<f32>, qr: vec4<f32>) -> vec4<f32> {
  let ln = qsafe_norm4(ql);
  let rn = qsafe_norm4(qr);
  return qmul4(qmul4(ln, v), qconj4(rn));
}

fn rot4_dq_inv(v: vec4<f32>, ql: vec4<f32>, qr: vec4<f32>) -> vec4<f32> {
  return rot4_dq(v, vec4<f32>(-ql.xyz, ql.w), vec4<f32>(-qr.xyz, qr.w));
}

fn world4_to_obs4(p4: vec4<f32>) -> vec4<f32> {
  let shift = vec4<f32>(p4.x, p4.y - 1.2, p4.z, p4.w - u.space_p.x);
  let r = rot4_dq_inv(shift, u.cam_ql, u.cam_qr);
  return vec4<f32>(r.x, r.y + 1.2, r.z, r.w);
}

fn obs4_to_3(p_obs: vec4<f32>, cw: f32) -> vec3<f32> {
  let denom = max(cw - p_obs.w, 0.32);
  return p_obs.xyz * (cw / denom);
}

fn proj4_to_3(p4: vec4<f32>, cw: f32) -> vec3<f32> {
  return obs4_to_3(world4_to_obs4(p4), cw);
}

fn w_depth_color(wn: f32, hue_id: f32) -> vec3<f32> {
  let t = clamp(wn, -1.0, 1.0);
  let c_cyan = vec3<f32>(0.05, 0.90, 1.00);   // electric cyan-teal (-W)
  let c_ceru = vec3<f32>(0.34, 0.54, 1.00);   // luminous cerulean
  let c_mid  = vec3<f32>(0.76, 0.60, 1.00);   // pearl-indigo/violet (0)
  let c_gold = vec3<f32>(1.00, 0.72, 0.24);   // molten gold-amber
  let c_rose = vec3<f32>(1.00, 0.24, 0.66);   // neon rose-magenta (+W)

  var base = c_mid;
  if (t < 0.0) {
    let k = -t;
    base = mix(c_mid, c_ceru, smoothstep(0.0, 0.45, k));
    base = mix(base, c_cyan, smoothstep(0.35, 1.0, k));
  } else {
    base = mix(c_mid, c_gold, smoothstep(0.0, 0.52, t));
    base = mix(base, c_rose, smoothstep(0.45, 1.0, t));
  }

  let ang = fract(hue_id * 0.193) * 0.40 - 0.20;
  let ca = cos(ang);
  let sa = sin(ang);
  let kv = vec3<f32>(0.57735);
  return clamp(base * ca + cross(kv, base) * sa + kv * dot(kv, base) * (1.0 - ca), vec3<f32>(0.05), vec3<f32>(1.0));
}

fn hopf_palette(phase: f32) -> vec3<f32> {
  let a = vec3<f32>(0.58, 0.56, 0.74);
  let b = vec3<f32>(0.42, 0.36, 0.28);
  let c = vec3<f32>(1.0, 1.0, 1.0);
  let d = vec3<f32>(0.52, 0.76, 0.06);
  return clamp(a + b * cos(6.28318 * (c * phase + d)), vec3<f32>(0.08), vec3<f32>(1.0));
}
`;

const SKY_WGSL = /* wgsl */ `
${COMMON_WGSL}

struct SkyVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vs_sky(@builtin(vertex_index) vidx: u32) -> SkyVOut {
  var pts = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0)
  );
  let p = pts[vidx];
  var res: SkyVOut;
  res.pos = vec4<f32>(p, 0.9999, 1.0);
  res.ndc = p;
  return res;
}

fn hash31(p: vec3<f32>) -> f32 {
  var q = fract(p * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

fn stars_layer(rd: vec3<f32>, scale_f: f32, thresh: f32, gtime: f32) -> vec2<f32> {
  let cell = floor(rd * scale_f);
  let h = hash31(cell);
  if (h < thresh) {
    return vec2<f32>(0.0, 0.0);
  }
  let f = fract(rd * scale_f) - 0.5;
  let jx = (hash31(cell + vec3<f32>(1.7, 3.1, 5.3)) - 0.5) * 0.58;
  let jy = (hash31(cell + vec3<f32>(7.2, 2.4, 9.1)) - 0.5) * 0.58;
  let jz = (hash31(cell + vec3<f32>(4.6, 8.9, 1.3)) - 0.5) * 0.58;
  let d = length(f - vec3<f32>(jx, jy, jz));
  let b = smoothstep(0.16, 0.014, d);
  let twinkle = 0.70 + 0.30 * sin(gtime * (1.1 + fract(h * 17.3) * 2.8) + h * 48.0);
  return vec2<f32>(b * twinkle * (0.45 + 0.55 * fract(h * 91.7)), fract(h * 37.9));
}

@fragment
fn fs_sky(fin: SkyVOut) -> @location(0) vec4<f32> {
  let p_near = u.ivp * vec4<f32>(fin.ndc, 0.0, 1.0);
  let p_far = u.ivp * vec4<f32>(fin.ndc, 1.0, 1.0);
  let w0 = p_near.xyz / max(abs(p_near.w), 1e-5);
  let w1 = p_far.xyz / max(abs(p_far.w), 1e-5);
  let rd = normalize(w1 - w0);
  let gtime = u.cam_time.w;
  let obs_w = u.space_p.x;
  let q_shift = u.cam_ql.xyz;

  // Slightly warp celestial direction by 4D observer orientation for surreal S^3 parallax
  let rd_s3 = normalize(rd + q_shift * 0.28);

  let up_t = clamp(rd.y * 0.5 + 0.5, 0.0, 1.0);
  let horizon = pow(1.0 - abs(rd.y), 3.6);

  let col_zenith = vec3<f32>(0.008, 0.010, 0.036);
  let col_mid    = vec3<f32>(0.026, 0.022, 0.082);
  let col_nadir  = vec3<f32>(0.006, 0.009, 0.028);
  var col = mix(col_nadir, col_mid, smoothstep(0.0, 0.50, up_t));
  col = mix(col, col_zenith, smoothstep(0.50, 1.0, up_t));

  // Iridescent violet / cyan / amber aurora ribbons tied to observerW & cam_ql
  let ph_a = rd_s3.x * 3.2 + rd_s3.z * 2.1 + obs_w * 0.85 + gtime * 0.045;
  let ph_b = rd_s3.z * 2.9 - rd_s3.y * 2.7 - obs_w * 0.62 - gtime * 0.035;
  let ribbon_a = pow(sin(ph_a + sin(ph_b) * 1.15) * 0.5 + 0.5, 3.2);
  let ribbon_b = pow(cos(ph_b + cos(ph_a * 0.7) * 0.9) * 0.5 + 0.5, 3.8);
  let aurora_env = smoothstep(-0.35, 0.65, abs(rd.y) + 0.22) * (0.35 + 0.65 * horizon);

  let col_aurora_v = vec3<f32>(0.22, 0.06, 0.42);
  let col_aurora_c = vec3<f32>(0.02, 0.22, 0.34);
  let col_aurora_g = vec3<f32>(0.36, 0.16, 0.04);
  let col_aurora_r = vec3<f32>(0.30, 0.04, 0.18);

  col += col_aurora_v * ribbon_a * aurora_env * 0.62;
  col += col_aurora_c * ribbon_b * (0.35 + 0.65 * horizon) * 0.55;
  let w_glow = clamp(obs_w * 0.35, -1.0, 1.0);
  col += mix(col_aurora_c, col_aurora_g, w_glow * 0.5 + 0.5) * ribbon_a * ribbon_b * 0.42;
  col += col_aurora_r * pow(ribbon_a * ribbon_b, 1.8) * smoothstep(-0.2, 0.5, rd_s3.y) * 0.45;

  // Delicate luminous S^3 equatorial dust band
  let band = exp(-pow(dot(rd_s3, normalize(vec3<f32>(0.32, 0.78, -0.54))) * 4.2, 2.0));
  col += mix(vec3<f32>(0.06, 0.05, 0.16), vec3<f32>(0.14, 0.08, 0.22), ribbon_a) * band * 0.55;

  // Deep crisp horizon haze
  col += vec3<f32>(0.05, 0.05, 0.14) * horizon * 0.45;

  // Multi-scale crisp twinkling starfield wrapping full S^3 sphere
  let s1 = stars_layer(rd_s3, 68.0, 0.990, gtime);
  let s2 = stars_layer(rd_s3 + vec3<f32>(0.37, 0.19, 0.61), 124.0, 0.9942, gtime);
  let s3 = stars_layer(rd_s3 + vec3<f32>(-0.29, 0.47, 0.13), 210.0, 0.9962, gtime);

  let st_col_1 = mix(vec3<f32>(0.76, 0.92, 1.00), vec3<f32>(1.00, 0.88, 0.72), s1.y);
  let st_col_2 = mix(vec3<f32>(0.88, 0.76, 1.00), vec3<f32>(0.68, 0.95, 1.00), s2.y);
  let st_col_3 = vec3<f32>(0.95, 0.94, 1.00);
  let star_vis = 0.42 + 0.58 * smoothstep(-0.25, 0.25, rd.y);
  col += (st_col_1 * s1.x * 1.15 + st_col_2 * s2.x * 0.78 + st_col_3 * s3.x * 0.52) * star_vis;

  return vec4<f32>(col, 1.0);
}
`;

const HOPF_WGSL = /* wgsl */ `
${COMMON_WGSL}

@group(0) @binding(1) var<storage, read> hopf_segs: array<f32>;

struct HopfVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) side: f32,
  @location(1) tint: vec3<f32>,
  @location(2) vis_flag: f32,
  @location(3) pulse: f32,
};

@vertex
fn vs_hopf(
  @builtin(vertex_index) vidx: u32,
  @builtin(instance_index) inst: u32
) -> HopfVOut {
  var res: HopfVOut;
  res.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
  res.side = 0.0;
  res.tint = vec3<f32>(0.5);
  res.vis_flag = 0.0;
  res.pulse = 0.0;

  if (u.space_p.z < 0.5) {
    return res;
  }

  let o = inst * 12u;
  let pa_raw = vec4<f32>(hopf_segs[o], hopf_segs[o + 1u], hopf_segs[o + 2u], hopf_segs[o + 3u]);
  let pb_raw = vec4<f32>(hopf_segs[o + 4u], hopf_segs[o + 5u], hopf_segs[o + 6u], hopf_segs[o + 7u]);
  let t_norm = hopf_segs[o + 8u];
  let f_norm = hopf_segs[o + 9u];
  let seg_t = hopf_segs[o + 10u];
  let gtime = u.cam_time.w;

  // Gentle continuous Clifford drift around center (0, 1.7, 0, 0)
  let c0 = vec4<f32>(0.0, 1.7, 0.0, 0.0);
  let a_l = gtime * 0.075;
  let a_r = gtime * 0.048;
  let ql_d = vec4<f32>(sin(a_l) * 0.35, sin(a_l * 0.61) * 0.25, sin(a_l * 0.83) * 0.22, cos(a_l));
  let qr_d = vec4<f32>(sin(a_r * 0.72) * 0.28, sin(a_r) * 0.32, sin(a_r * 0.54) * 0.20, cos(a_r));

  let pa_w = rot4_dq(pa_raw - c0, ql_d, qr_d) + c0;
  let pb_w = rot4_dq(pb_raw - c0, ql_d, qr_d) + c0;

  let pa_obs = world4_to_obs4(pa_w);
  let pb_obs = world4_to_obs4(pb_w);

  // Soft wide focal distance so S^3 Hopf fibers wrap gracefully around the whole sky
  let hopf_cw = max(u.hyper_p.x * 2.25, 8.8);
  let denom_a = hopf_cw - pa_obs.w;
  let denom_b = hopf_cw - pb_obs.w;
  if (denom_a <= 0.75 || denom_b <= 0.75) {
    return res;
  }

  let p3a = pa_obs.xyz * (hopf_cw / denom_a);
  let p3b = pb_obs.xyz * (hopf_cw / denom_b);

  let ca = u.vp * vec4<f32>(p3a, 1.0);
  let cb = u.vp * vec4<f32>(p3b, 1.0);
  if (ca.w <= 0.12 || cb.w <= 0.12) {
    return res;
  }

  var t_vals = array<f32, 6>(0.0, 1.0, 0.0, 1.0, 1.0, 0.0);
  var s_vals = array<f32, 6>(-1.0, -1.0, 1.0, -1.0, 1.0, 1.0);
  let tv = t_vals[vidx];
  let sv = s_vals[vidx];

  let vw = max(u.view_p.x, 1.0);
  let vh = max(u.view_p.y, 1.0);
  let aspect = vw / vh;
  let ndc_a = ca.xy / ca.w;
  let ndc_b = cb.xy / cb.w;
  let delta = (ndc_b - ndc_a) * vec2<f32>(aspect, 1.0);
  let dlen = length(delta);
  let dir = select(vec2<f32>(1.0, 0.0), delta / max(dlen, 1e-5), dlen > 1e-5);
  let perp = vec2<f32>(-dir.y, dir.x);

  let w_obs = mix(pa_obs.w, pb_obs.w, tv);
  let d_obs = mix(denom_a, denom_b, tv);
  let half_px = mix(2.2, 3.6, 1.0 - t_norm) * clamp(hopf_cw / max(d_obs, 2.2), 0.55, 1.55);
  let off_ndc = vec2<f32>(perp.x / aspect, perp.y) * (half_px * 2.0 / vh);

  var cp = mix(ca, cb, tv);
  cp.x += off_ndc.x * sv * cp.w;
  cp.y += off_ndc.y * sv * cp.w;

  let sing_fade = smoothstep(0.75, 3.2, d_obs);
  let w_fade = exp(-w_obs * w_obs * 0.032);
  let torus_fade = mix(0.28, 0.19, t_norm);
  let flow = 0.62 + 0.38 * sin((seg_t + f_norm * 1.3 + t_norm * 0.7) * 6.28318 * 2.0 - gtime * 1.05);

  res.pos = cp;
  res.side = sv;
  res.tint = mix(hopf_palette(f_norm + t_norm * 0.35 + gtime * 0.04), w_depth_color(w_obs * 0.22, f_norm * 10.0), 0.42);
  res.vis_flag = sing_fade * w_fade * torus_fade;
  res.pulse = flow;
  return res;
}

@fragment
fn fs_hopf(fin: HopfVOut) -> @location(0) vec4<f32> {
  if (fin.vis_flag < 0.005) {
    discard;
  }
  let ad = abs(fin.side);
  let core = exp(-ad * ad * 8.5) * fin.pulse;
  let halo = exp(-ad * ad * 2.1) * 0.55;
  let rgb = fin.tint * (halo + core * 1.35) + vec3<f32>(0.92, 0.96, 1.0) * core * 0.35;
  let alpha = clamp((core * 0.92 + halo * 0.48) * fin.vis_flag, 0.0, 0.75);
  return vec4<f32>(rgb * alpha, alpha);
}
`;

const LATTICE_WGSL = /* wgsl */ `
${COMMON_WGSL}

@group(0) @binding(1) var<storage, read> lat_segs: array<f32>;

struct LatVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) side: f32,
  @location(1) tint: vec3<f32>,
  @location(2) vis_flag: f32,
};

@vertex
fn vs_lat(
  @builtin(vertex_index) vidx: u32,
  @builtin(instance_index) inst: u32
) -> LatVOut {
  var res: LatVOut;
  res.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
  res.side = 0.0;
  res.tint = vec3<f32>(0.5);
  res.vis_flag = 0.0;

  if (u.space_p.y < 0.5) {
    return res;
  }

  let o = inst * 12u;
  var pa_w = vec4<f32>(lat_segs[o], lat_segs[o + 1u], lat_segs[o + 2u], lat_segs[o + 3u]);
  var pb_w = vec4<f32>(lat_segs[o + 4u], lat_segs[o + 5u], lat_segs[o + 6u], lat_segs[o + 7u]);
  let kind_f = lat_segs[o + 8u];
  let alpha_base = lat_segs[o + 10u];
  let width_px = lat_segs[o + 11u];

  // Dynamic w_slice reference cube tracks u.hyper_p.y directly in world 4D
  if (kind_f > 1.5) {
    pa_w.w = u.hyper_p.y;
    pb_w.w = u.hyper_p.y;
  }

  let pa_obs = world4_to_obs4(pa_w);
  let pb_obs = world4_to_obs4(pb_w);
  let cw = u.hyper_p.x;
  let wb = max(u.hyper_p.z, 0.5);

  let denom_a = cw - pa_obs.w;
  let denom_b = cw - pb_obs.w;
  if (denom_a <= 0.34 || denom_b <= 0.34) {
    return res;
  }

  let p3a = obs4_to_3(pa_obs, cw);
  let p3b = obs4_to_3(pb_obs, cw);
  let ca = u.vp * vec4<f32>(p3a, 1.0);
  let cb = u.vp * vec4<f32>(p3b, 1.0);
  if (ca.w <= 0.08 || cb.w <= 0.08) {
    return res;
  }

  var t_vals = array<f32, 6>(0.0, 1.0, 0.0, 1.0, 1.0, 0.0);
  var s_vals = array<f32, 6>(-1.0, -1.0, 1.0, -1.0, 1.0, 1.0);
  let tv = t_vals[vidx];
  let sv = s_vals[vidx];

  let vw = max(u.view_p.x, 1.0);
  let vh = max(u.view_p.y, 1.0);
  let aspect = vw / vh;
  let ndc_a = ca.xy / ca.w;
  let ndc_b = cb.xy / cb.w;
  let delta = (ndc_b - ndc_a) * vec2<f32>(aspect, 1.0);
  let dlen = length(delta);
  let dir = select(vec2<f32>(1.0, 0.0), delta / max(dlen, 1e-5), dlen > 1e-5);
  let perp = vec2<f32>(-dir.y, dir.x);

  let w_world = mix(pa_w.w, pb_w.w, tv);
  let w_obs = mix(pa_obs.w, pb_obs.w, tv);
  let d_obs = mix(denom_a, denom_b, tv);
  let persp_w = clamp(cw / max(d_obs, 0.55), 0.45, 2.0);
  let plane_flare = exp(-w_obs * w_obs * 1.45);
  let half_px = width_px * (0.62 + 0.38 * persp_w) * (1.0 + plane_flare * 0.25);
  let off_ndc = vec2<f32>(perp.x / aspect, perp.y) * (half_px * 2.0 / vh);

  var cp = mix(ca, cb, tv);
  cp.x += off_ndc.x * sv * cp.w;
  cp.y += off_ndc.y * sv * cp.w;

  let sing_fade = smoothstep(0.34, 1.15, d_obs);
  let w_dim = exp(-w_obs * w_obs * 0.145);

  var tint = w_depth_color(w_world / wb, 0.0);
  if (kind_f < 0.5) {
    // Floor volume lattice: sleek cyan-violet-indigo grid
    tint = mix(vec3<f32>(0.24, 0.34, 0.72), tint, 0.62);
  } else if (kind_f < 1.5) {
    // Giant outer Hyper-Cathedral ribs: majestic obsidian-gold & cyan sheen
    tint = mix(tint, vec3<f32>(0.98, 0.80, 0.42), plane_flare * 0.52);
  } else {
    // Luminous golden-violet w_slice cube
    tint = mix(vec3<f32>(1.00, 0.78, 0.28), vec3<f32>(0.78, 0.46, 1.00), 0.35 + 0.25 * sin(u.cam_time.w * 1.8));
  }

  let boost = select(0.95, 1.45, kind_f > 1.5) + plane_flare * 0.45;
  res.pos = cp;
  res.side = sv;
  res.tint = tint * boost;
  res.vis_flag = clamp(alpha_base * sing_fade * w_dim, 0.0, 0.95);
  return res;
}

@fragment
fn fs_lat(fin: LatVOut) -> @location(0) vec4<f32> {
  if (fin.vis_flag < 0.008) {
    discard;
  }
  let ad = abs(fin.side);
  let core = exp(-ad * ad * 10.5);
  let halo = exp(-ad * ad * 2.5) * 0.52;
  let rgb = fin.tint * (halo + core * 0.95) + vec3<f32>(1.0, 0.97, 0.92) * core * 0.28;
  let alpha = clamp((core * 0.88 + halo * 0.44) * fin.vis_flag, 0.0, 0.92);
  return vec4<f32>(rgb * alpha, alpha);
}
`;

const FLOOR_WGSL = /* wgsl */ `
${COMMON_WGSL}

@group(0) @binding(1) var<storage, read> bodies: array<f32>;

struct FloorVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) wpos: vec3<f32>,
};

@vertex
fn vs_floor(@builtin(vertex_index) vidx: u32) -> FloorVOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0),
    vec2<f32>(1.0, -1.0),  vec2<f32>(1.0, 1.0),  vec2<f32>(-1.0, 1.0)
  );
  let q = quad[vidx] * 28.0;
  let wp = vec3<f32>(q.x, 0.0, q.y);
  var res: FloorVOut;
  res.pos = u.vp * vec4<f32>(wp, 1.0);
  res.wpos = wp;
  return res;
}

@fragment
fn fs_floor(fin: FloorVOut) -> @location(0) vec4<f32> {
  let wp = fin.wpos;
  let dist = length(wp.xz);
  let fade = 1.0 - smoothstep(8.5, 24.0, dist);
  if (fade <= 0.002) {
    discard;
  }

  let cw = u.hyper_p.x;
  let ws = u.hyper_p.y;
  let wb = max(u.hyper_p.z, 0.5);
  let bcount = u32(max(u.counts_p.y, 0.0));
  let cam = u.cam_time.xyz;
  let vd = normalize(cam - wp);

  // Subtle dark obsidian-violet reflective grounding veil (lets 4D lattice shine right through!)
  var col = vec3<f32>(0.016, 0.016, 0.044);
  let fres = pow(1.0 - clamp(vd.y, 0.0, 1.0), 3.4);
  col += vec3<f32>(0.042, 0.028, 0.095) * fres;

  // Delicate metric rings & faint 1m reference hairline
  let g_maj = abs(fract(wp.xz - 0.5) - 0.5) / max(fwidth(wp.xz), vec2<f32>(1e-4));
  let line_maj = 1.0 - min(min(g_maj.x, g_maj.y), 1.0);
  col += vec3<f32>(0.22, 0.28, 0.54) * line_maj * 0.24 * (1.0 - smoothstep(5.0, 16.0, dist));

  let r_fw = max(fwidth(dist) * 1.5, 0.02);
  let ring_a = 1.0 - smoothstep(0.0, r_fw, abs(dist - 2.6));
  let ring_b = 1.0 - smoothstep(0.0, r_fw, abs(dist - 5.2));
  let ws_col = w_depth_color(ws / wb, 0.0);
  col += ws_col * ring_a * 0.34;
  col += vec3<f32>(0.42, 0.32, 0.78) * ring_b * 0.24;

  // Analytical observer-transformed contact shadows & W-tinted foot glow rings
  let cap_n = min(bcount, 64u);
  for (var i = 0u; i < cap_n; i = i + 1u) {
    let o = i * 24u;
    let p4 = vec4<f32>(bodies[o], bodies[o + 1u], bodies[o + 2u], bodies[o + 3u]);
    let p_obs = world4_to_obs4(p4);
    let p3 = obs4_to_3(p_obs, cw);
    let h_ext = max(max(bodies[o + 12u], bodies[o + 13u]), max(bodies[o + 14u], 0.25));
    let sc = max(bodies[o + 22u], 0.1);
    let role_f = bodies[o + 17u];
    let rad = h_ext * sc * (cw / max(cw - p_obs.w, 0.32)) * 1.15;
    let d_xz = length(wp.xz - p3.xz);
    let height_f = clamp(1.0 - max(p3.y, 0.0) / 5.5, 0.0, 1.0);

    let sh = exp(-(d_xz * d_xz) / max(rad * rad * 0.65, 0.06)) * height_f * 0.45;
    col *= (1.0 - sh);

    let w_col = select(
      w_depth_color(p4.w / wb, bodies[o + 21u]),
      mix(vec3<f32>(0.98, 0.78, 0.34), vec3<f32>(0.22, 0.88, 1.00), 0.5),
      role_f > 1.5
    );
    let contact = bodies[o + 18u];
    let w_contact = bodies[o + 19u];
    let ring_r = rad * (0.95 + 0.18 * (1.0 - height_f));
    let ring_band = exp(-pow((d_xz - ring_r) / max(0.055, rad * 0.08), 2.0));
    let ring_gain = (0.28 * height_f + 0.38 * contact + 0.44 * w_contact) * select(1.0, 0.65, role_f > 1.5);
    col += w_col * ring_band * ring_gain;
  }

  let veil_alpha = select(0.42, 0.58, u.space_p.y < 0.5) * fade;
  return vec4<f32>(col, veil_alpha);
}
`;

const FACE_WGSL = /* wgsl */ `
${COMMON_WGSL}

struct ShapeCfg {
  shape_id: i32,
  edge_count: i32,
  face_count: i32,
  node_count: i32,
};

@group(0) @binding(1) var<storage, read> bodies: array<f32>;
@group(1) @binding(0) var<uniform> scfg: ShapeCfg;
@group(1) @binding(1) var<storage, read> face_verts: array<f32>;

struct FaceVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) wpos: vec3<f32>,
  @location(1) wn: f32,
  @location(2) hue_id: f32,
  @location(3) vis_flag: f32,
  @location(4) is_sel: f32,
  @location(5) is_mono: f32,
  @location(6) w_prox: f32,
};

@vertex
fn vs_face(
  @builtin(vertex_index) vidx: u32,
  @builtin(instance_index) inst: u32
) -> FaceVOut {
  var res: FaceVOut;
  res.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
  res.vis_flag = 0.0;
  res.wpos = vec3<f32>(0.0);
  res.wn = 0.0;
  res.hue_id = 0.0;
  res.is_sel = 0.0;
  res.is_mono = 0.0;
  res.w_prox = 0.0;

  let o = inst * 24u;
  let sk = i32(round(bodies[o + 16u]));
  if (sk != scfg.shape_id || scfg.face_count <= 0) {
    return res;
  }

  let cw = u.hyper_p.x;
  let wb = max(u.hyper_p.z, 0.5);
  let pos4 = vec4<f32>(bodies[o], bodies[o + 1u], bodies[o + 2u], bodies[o + 3u]);
  let ql = vec4<f32>(bodies[o + 4u], bodies[o + 5u], bodies[o + 6u], bodies[o + 7u]);
  let qr = vec4<f32>(bodies[o + 8u], bodies[o + 9u], bodies[o + 10u], bodies[o + 11u]);
  let he = vec4<f32>(bodies[o + 12u], bodies[o + 13u], bodies[o + 14u], bodies[o + 15u]);
  let role_f = bodies[o + 17u];
  let sc = max(bodies[o + 22u], 0.01);
  let eid = bodies[o + 23u];
  let sel_id = u.counts_p.x;
  let hi = bodies[o + 20u];

  let fo = vidx * 4u;
  let lv = vec4<f32>(face_verts[fo], face_verts[fo + 1u], face_verts[fo + 2u], face_verts[fo + 3u]) * he * sc;
  let r4_w = rot4_dq(lv, ql, qr) + pos4;
  let r4_obs = world4_to_obs4(r4_w);
  let p3 = obs4_to_3(r4_obs, cw);

  let sing_fade = smoothstep(0.18, 0.95, cw - r4_obs.w);

  res.pos = u.vp * vec4<f32>(p3, 1.0);
  res.wpos = p3;
  res.wn = r4_w.w / wb;
  res.hue_id = bodies[o + 21u];
  res.vis_flag = sing_fade;
  res.is_sel = max(hi, select(0.0, 1.0, sel_id >= 0.0 && abs(eid - sel_id) < 0.25));
  res.is_mono = select(0.0, 1.0, role_f > 1.5);
  res.w_prox = exp(-r4_obs.w * r4_obs.w * 1.6);
  return res;
}

@fragment
fn fs_face(fin: FaceVOut) -> @location(0) vec4<f32> {
  if (fin.vis_flag < 0.02) {
    discard;
  }
  let view_mode = i32(round(u.hyper_p.w));
  let nx = dpdx(fin.wpos);
  let ny = dpdy(fin.wpos);
  let n_raw = cross(nx, ny);
  let n_len = length(n_raw);
  let n = select(vec3<f32>(0.0, 1.0, 0.0), n_raw / max(n_len, 1e-6), n_len > 1e-7);
  let vd = normalize(u.cam_time.xyz - fin.wpos);
  let ndv = abs(dot(n, vd));
  let fres = pow(1.0 - clamp(ndv, 0.0, 1.0), 2.3);

  let l_key = normalize(vec3<f32>(0.52, 0.78, 0.34));
  let hv = normalize(l_key + vd);
  let spec = pow(max(abs(dot(n, hv)), 0.0), 34.0);

  if (fin.is_mono > 0.5) {
    // Dark obsidian-violet cathedral glass monoliths with gold/cyan sheen near w_obs = 0
    let sheen_col = mix(vec3<f32>(0.22, 0.88, 1.00), vec3<f32>(1.00, 0.80, 0.34), clamp(fin.wn * 0.5 + 0.5, 0.0, 1.0));
    var mcol = vec3<f32>(0.045, 0.032, 0.115);
    mcol = mix(mcol, sheen_col, fres * (0.38 + 0.36 * fin.w_prox));
    mcol += vec3<f32>(1.00, 0.90, 0.65) * spec * 0.42;
    if (fin.is_sel > 0.2) {
      mcol = mix(mcol, vec3<f32>(1.0, 0.90, 0.45), 0.30);
    }
    let m_alpha = clamp((0.18 + fres * 0.20 + fin.w_prox * 0.08 + fin.is_sel * 0.06) * fin.vis_flag, 0.0, 0.55);
    return vec4<f32>(mcol, m_alpha);
  }

  let base_alpha = select(0.145, 0.082, view_mode == 0);
  var col = w_depth_color(fin.wn, fin.hue_id);
  col = mix(col, vec3<f32>(0.90, 0.95, 1.00), fres * 0.50);
  col += vec3<f32>(1.0, 0.96, 0.90) * spec * 0.62;
  if (fin.is_sel > 0.2) {
    col = mix(col, vec3<f32>(1.0, 0.90, 0.45), 0.38);
  }

  let alpha = clamp((base_alpha + fres * 0.17 + spec * 0.14 + fin.is_sel * 0.08) * fin.vis_flag, 0.0, 0.62);
  return vec4<f32>(col, alpha);
}
`;

const EDGE_WGSL = /* wgsl */ `
${COMMON_WGSL}

struct ShapeCfg {
  shape_id: i32,
  edge_count: i32,
  face_count: i32,
  node_count: i32,
};

@group(0) @binding(1) var<storage, read> bodies: array<f32>;
@group(1) @binding(0) var<uniform> scfg: ShapeCfg;
@group(1) @binding(1) var<storage, read> edge_pairs: array<f32>;

struct EdgeVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) side: f32,
  @location(1) wn: f32,
  @location(2) hue_id: f32,
  @location(3) vis_flag: f32,
  @location(4) is_sel: f32,
  @location(5) is_hero: f32,
  @location(6) is_mono: f32,
  @location(7) w_flare: f32,
};

@vertex
fn vs_edge(
  @builtin(vertex_index) vidx: u32,
  @builtin(instance_index) inst: u32
) -> EdgeVOut {
  var res: EdgeVOut;
  res.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
  res.side = 0.0;
  res.wn = 0.0;
  res.hue_id = 0.0;
  res.vis_flag = 0.0;
  res.is_sel = 0.0;
  res.is_hero = 0.0;
  res.is_mono = 0.0;
  res.w_flare = 0.0;

  let o = inst * 24u;
  let sk = i32(round(bodies[o + 16u]));
  if (sk != scfg.shape_id || scfg.edge_count <= 0) {
    return res;
  }

  let eidx = vidx / 6u;
  let corner = vidx % 6u;
  let eo = eidx * 8u;

  var t_vals = array<f32, 6>(0.0, 1.0, 0.0, 1.0, 1.0, 0.0);
  var s_vals = array<f32, 6>(-1.0, -1.0, 1.0, -1.0, 1.0, 1.0);
  let t = t_vals[corner];
  let s = s_vals[corner];

  let cw = u.hyper_p.x;
  let wb = max(u.hyper_p.z, 0.5);
  let pos4 = vec4<f32>(bodies[o], bodies[o + 1u], bodies[o + 2u], bodies[o + 3u]);
  let ql = vec4<f32>(bodies[o + 4u], bodies[o + 5u], bodies[o + 6u], bodies[o + 7u]);
  let qr = vec4<f32>(bodies[o + 8u], bodies[o + 9u], bodies[o + 10u], bodies[o + 11u]);
  let he = vec4<f32>(bodies[o + 12u], bodies[o + 13u], bodies[o + 14u], bodies[o + 15u]);
  let role_f = bodies[o + 17u];
  let sc = max(bodies[o + 22u], 0.01);
  let is_hero = select(0.0, 1.0, role_f < 0.5);
  let is_mono = select(0.0, 1.0, role_f > 1.5);
  let eid = bodies[o + 23u];
  let sel_id = u.counts_p.x;
  let is_sel = max(bodies[o + 20u], select(0.0, 1.0, sel_id >= 0.0 && abs(eid - sel_id) < 0.25));

  let la = vec4<f32>(edge_pairs[eo], edge_pairs[eo + 1u], edge_pairs[eo + 2u], edge_pairs[eo + 3u]) * he * sc;
  let lb = vec4<f32>(edge_pairs[eo + 4u], edge_pairs[eo + 5u], edge_pairs[eo + 6u], edge_pairs[eo + 7u]) * he * sc;

  let ra_w = rot4_dq(la, ql, qr) + pos4;
  let rb_w = rot4_dq(lb, ql, qr) + pos4;
  let ra_obs = world4_to_obs4(ra_w);
  let rb_obs = world4_to_obs4(rb_w);
  let pa = obs4_to_3(ra_obs, cw);
  let pb = obs4_to_3(rb_obs, cw);

  let ca = u.vp * vec4<f32>(pa, 1.0);
  let cb = u.vp * vec4<f32>(pb, 1.0);
  if (ca.w <= 0.08 || cb.w <= 0.08) {
    return res;
  }

  let vw = max(u.view_p.x, 1.0);
  let vh = max(u.view_p.y, 1.0);
  let aspect = vw / vh;
  let ndc_a = ca.xy / ca.w;
  let ndc_b = cb.xy / cb.w;
  let delta = (ndc_b - ndc_a) * vec2<f32>(aspect, 1.0);
  let dlen = length(delta);
  let dir = select(vec2<f32>(1.0, 0.0), delta / max(dlen, 1e-5), dlen > 1e-5);
  let perp = vec2<f32>(-dir.y, dir.x);

  let w_world = mix(ra_w.w, rb_w.w, t);
  let w_obs = mix(ra_obs.w, rb_obs.w, t);
  let c_cur = mix(ca, cb, t);
  let persp_w = clamp(cw / max(cw - w_obs, 0.42), 0.55, 2.35);
  let is_sphere = sk == 1;
  let w_flare = exp(-w_obs * w_obs * 2.1);

  let base_px = select(select(select(4.0, 5.6, is_hero > 0.5), 2.7, is_sphere), 5.4, is_mono > 0.5) + is_sel * 2.4 + is_mono * w_flare * 2.2;
  let half_px = base_px * (0.68 + 0.32 * persp_w);
  let off_ndc = vec2<f32>(perp.x / aspect, perp.y) * (half_px * 2.0 / vh);

  var cp = c_cur;
  cp.x += off_ndc.x * s * cp.w;
  cp.y += off_ndc.y * s * cp.w;
  cp.z = max(0.0, cp.z - 0.00045 * cp.w);

  res.pos = cp;
  res.side = s;
  res.wn = w_world / wb;
  res.hue_id = bodies[o + 21u];
  res.vis_flag = smoothstep(0.18, 0.90, cw - w_obs);
  res.is_sel = is_sel;
  res.is_hero = is_hero;
  res.is_mono = is_mono;
  res.w_flare = max(w_flare, bodies[o + 19u]);
  return res;
}

@fragment
fn fs_edge(fin: EdgeVOut) -> @location(0) vec4<f32> {
  if (fin.vis_flag < 0.02) {
    discard;
  }
  let ad = abs(fin.side);
  let core = exp(-ad * ad * 12.0);
  let halo = exp(-ad * ad * 2.2) * 0.72;

  var col = w_depth_color(fin.wn, fin.hue_id);
  if (fin.is_mono > 0.5) {
    // Shimmering gold & electric cyan cathedral edges flaring when near w_obs = 0
    let gold = vec3<f32>(1.00, 0.80, 0.30);
    let cyan = vec3<f32>(0.18, 0.92, 1.00);
    col = mix(cyan, gold, 0.52 + 0.42 * clamp(fin.wn, -1.0, 1.0));
    col = mix(col, vec3<f32>(1.0, 0.95, 0.80), fin.w_flare * 0.48);
  }
  if (fin.is_sel > 0.2) {
    col = mix(col, vec3<f32>(1.0, 0.92, 0.48), 0.56);
  }
  if (fin.w_flare > 0.25 && fin.is_mono < 0.5) {
    col = mix(col, vec3<f32>(0.96, 0.98, 1.00), fin.w_flare * 0.25);
  }

  let rgb = col * halo * (1.0 + fin.w_flare * 0.32) + mix(col, vec3<f32>(1.0), 0.78) * core * (1.05 + fin.w_flare * 0.30);
  let alpha = clamp((core * 0.98 + halo * 0.56) * fin.vis_flag * (0.86 + 0.14 * fin.is_hero), 0.0, 1.0);
  return vec4<f32>(rgb * alpha, alpha);
}
`;

const ECHO_WGSL = /* wgsl */ `
${COMMON_WGSL}

struct ShapeCfg {
  shape_id: i32,
  edge_count: i32,
  face_count: i32,
  node_count: i32,
};

@group(0) @binding(1) var<storage, read> echo_bodies: array<f32>;
@group(1) @binding(0) var<uniform> scfg: ShapeCfg;
@group(1) @binding(1) var<storage, read> edge_pairs: array<f32>;

struct EchoVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) side: f32,
  @location(1) tint: vec3<f32>,
  @location(2) vis_flag: f32,
};

@vertex
fn vs_echo(
  @builtin(vertex_index) vidx: u32,
  @builtin(instance_index) inst: u32
) -> EchoVOut {
  var res: EchoVOut;
  res.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
  res.side = 0.0;
  res.tint = vec3<f32>(0.5);
  res.vis_flag = 0.0;

  if (u.space_p.w < 0.5) {
    return res;
  }

  let o = inst * 24u;
  let role_f = echo_bodies[o + 17u];
  let echo_k = echo_bodies[o + 20u];
  let sk = i32(round(echo_bodies[o + 16u]));
  if (role_f > 1.5 || echo_k <= 0.01 || sk != scfg.shape_id || scfg.edge_count <= 0) {
    return res;
  }

  let eidx = vidx / 6u;
  let corner = vidx % 6u;
  let eo = eidx * 8u;
  var t_vals = array<f32, 6>(0.0, 1.0, 0.0, 1.0, 1.0, 0.0);
  var s_vals = array<f32, 6>(-1.0, -1.0, 1.0, -1.0, 1.0, 1.0);
  let t = t_vals[corner];
  let s = s_vals[corner];

  let cw = u.hyper_p.x;
  let pos4 = vec4<f32>(echo_bodies[o], echo_bodies[o + 1u], echo_bodies[o + 2u], echo_bodies[o + 3u]);
  let ql = vec4<f32>(echo_bodies[o + 4u], echo_bodies[o + 5u], echo_bodies[o + 6u], echo_bodies[o + 7u]);
  let qr = vec4<f32>(echo_bodies[o + 8u], echo_bodies[o + 9u], echo_bodies[o + 10u], echo_bodies[o + 11u]);
  let he = vec4<f32>(echo_bodies[o + 12u], echo_bodies[o + 13u], echo_bodies[o + 14u], echo_bodies[o + 15u]);
  let sc = max(echo_bodies[o + 22u], 0.01);

  let la = vec4<f32>(edge_pairs[eo], edge_pairs[eo + 1u], edge_pairs[eo + 2u], edge_pairs[eo + 3u]) * he * sc;
  let lb = vec4<f32>(edge_pairs[eo + 4u], edge_pairs[eo + 5u], edge_pairs[eo + 6u], edge_pairs[eo + 7u]) * he * sc;

  let ra_obs = world4_to_obs4(rot4_dq(la, ql, qr) + pos4);
  let rb_obs = world4_to_obs4(rot4_dq(lb, ql, qr) + pos4);
  let pa = obs4_to_3(ra_obs, cw);
  let pb = obs4_to_3(rb_obs, cw);
  let ca = u.vp * vec4<f32>(pa, 1.0);
  let cb = u.vp * vec4<f32>(pb, 1.0);
  if (ca.w <= 0.08 || cb.w <= 0.08) {
    return res;
  }

  let vw = max(u.view_p.x, 1.0);
  let vh = max(u.view_p.y, 1.0);
  let aspect = vw / vh;
  let ndc_a = ca.xy / ca.w;
  let ndc_b = cb.xy / cb.w;
  let delta = (ndc_b - ndc_a) * vec2<f32>(aspect, 1.0);
  let dlen = length(delta);
  let dir = select(vec2<f32>(1.0, 0.0), delta / max(dlen, 1e-5), dlen > 1e-5);
  let perp = vec2<f32>(-dir.y, dir.x);

  let w_obs = mix(ra_obs.w, rb_obs.w, t);
  let half_px = mix(1.9, 3.1, echo_k);
  let off_ndc = vec2<f32>(perp.x / aspect, perp.y) * (half_px * 2.0 / vh);

  var cp = mix(ca, cb, t);
  cp.x += off_ndc.x * s * cp.w;
  cp.y += off_ndc.y * s * cp.w;

  // Chromatic prism echo shift: oldest = cyan, mid = violet, newest = molten rose-gold
  let c_old = vec3<f32>(0.08, 0.85, 1.00);
  let c_mid = vec3<f32>(0.76, 0.36, 1.00);
  let c_new = vec3<f32>(1.00, 0.56, 0.42);
  var prism = mix(c_old, c_mid, smoothstep(0.0, 0.55, echo_k));
  prism = mix(prism, c_new, smoothstep(0.45, 1.0, echo_k));

  res.pos = cp;
  res.side = s;
  res.tint = prism;
  res.vis_flag = echo_k * 0.28 * smoothstep(0.22, 0.95, cw - w_obs);
  return res;
}

@fragment
fn fs_echo(fin: EchoVOut) -> @location(0) vec4<f32> {
  if (fin.vis_flag < 0.005) {
    discard;
  }
  let ad = abs(fin.side);
  let glow = exp(-ad * ad * 4.2);
  let alpha = clamp(glow * fin.vis_flag, 0.0, 0.48);
  return vec4<f32>(fin.tint * alpha * 1.2, alpha);
}
`;

const NODE_WGSL = /* wgsl */ `
${COMMON_WGSL}

struct ShapeCfg {
  shape_id: i32,
  edge_count: i32,
  face_count: i32,
  node_count: i32,
};

@group(0) @binding(1) var<storage, read> bodies: array<f32>;
@group(1) @binding(0) var<uniform> scfg: ShapeCfg;
@group(1) @binding(1) var<storage, read> node_verts: array<f32>;

struct NodeVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) wn: f32,
  @location(2) hue_id: f32,
  @location(3) vis_flag: f32,
  @location(4) is_sel: f32,
  @location(5) is_mono: f32,
  @location(6) w_flare: f32,
};

@vertex
fn vs_node(
  @builtin(vertex_index) vidx: u32,
  @builtin(instance_index) inst: u32
) -> NodeVOut {
  var res: NodeVOut;
  res.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
  res.uv = vec2<f32>(0.0);
  res.wn = 0.0;
  res.hue_id = 0.0;
  res.vis_flag = 0.0;
  res.is_sel = 0.0;
  res.is_mono = 0.0;
  res.w_flare = 0.0;

  let o = inst * 24u;
  let sk = i32(round(bodies[o + 16u]));
  if (sk != scfg.shape_id || scfg.node_count <= 0) {
    return res;
  }

  let nidx = vidx / 6u;
  let corner = vidx % 6u;
  var qx = array<f32, 6>(-1.0, 1.0, -1.0, 1.0, 1.0, -1.0);
  var qy = array<f32, 6>(-1.0, -1.0, 1.0, -1.0, 1.0, 1.0);
  let q = vec2<f32>(qx[corner], qy[corner]);

  let cw = u.hyper_p.x;
  let wb = max(u.hyper_p.z, 0.5);
  let pos4 = vec4<f32>(bodies[o], bodies[o + 1u], bodies[o + 2u], bodies[o + 3u]);
  let ql = vec4<f32>(bodies[o + 4u], bodies[o + 5u], bodies[o + 6u], bodies[o + 7u]);
  let qr = vec4<f32>(bodies[o + 8u], bodies[o + 9u], bodies[o + 10u], bodies[o + 11u]);
  let he = vec4<f32>(bodies[o + 12u], bodies[o + 13u], bodies[o + 14u], bodies[o + 15u]);
  let role_f = bodies[o + 17u];
  let is_mono = select(0.0, 1.0, role_f > 1.5);
  let sc = max(bodies[o + 22u], 0.01);
  let eid = bodies[o + 23u];
  let sel_id = u.counts_p.x;
  let is_sel = max(bodies[o + 20u], select(0.0, 1.0, sel_id >= 0.0 && abs(eid - sel_id) < 0.25));

  let no = nidx * 4u;
  let lv = vec4<f32>(node_verts[no], node_verts[no + 1u], node_verts[no + 2u], node_verts[no + 3u]) * he * sc;
  let r4_w = rot4_dq(lv, ql, qr) + pos4;
  let r4_obs = world4_to_obs4(r4_w);
  let p3 = obs4_to_3(r4_obs, cw);
  var cp = u.vp * vec4<f32>(p3, 1.0);
  if (cp.w <= 0.08) {
    return res;
  }

  let vw = max(u.view_p.x, 1.0);
  let vh = max(u.view_p.y, 1.0);
  let persp_w = clamp(cw / max(cw - r4_obs.w, 0.42), 0.5, 2.4);
  let w_flare = exp(-r4_obs.w * r4_obs.w * 2.1);
  let rad_px = (select(9.6, 6.2, sk == 1) + is_mono * (2.6 + w_flare * 3.0) + is_sel * 3.5) * (0.64 + 0.36 * persp_w);
  cp.x += (q.x * rad_px * 2.0 / vw) * cp.w;
  cp.y += (q.y * rad_px * 2.0 / vh) * cp.w;
  cp.z = max(0.0, cp.z - 0.00065 * cp.w);

  res.pos = cp;
  res.uv = q;
  res.wn = r4_w.w / wb;
  res.hue_id = bodies[o + 21u];
  res.vis_flag = smoothstep(0.18, 0.90, cw - r4_obs.w);
  res.is_sel = is_sel;
  res.is_mono = is_mono;
  res.w_flare = w_flare;
  return res;
}

@fragment
fn fs_node(fin: NodeVOut) -> @location(0) vec4<f32> {
  if (fin.vis_flag < 0.02) {
    discard;
  }
  let r = length(fin.uv);
  if (r > 1.0) {
    discard;
  }
  let core = exp(-r * r * 18.0);
  let glow = exp(-r * r * 4.2) * 0.65;
  // Crisp 4-point diffraction star-burst spikes
  let spike_h = exp(-abs(fin.uv.y) * 18.0) * exp(-abs(fin.uv.x) * 3.6);
  let spike_v = exp(-abs(fin.uv.x) * 18.0) * exp(-abs(fin.uv.y) * 3.6);
  let star = (spike_h + spike_v) * (0.45 + 0.35 * fin.w_flare);

  var col = w_depth_color(fin.wn, fin.hue_id);
  if (fin.is_mono > 0.5) {
    col = mix(vec3<f32>(0.18, 0.90, 1.00), vec3<f32>(1.00, 0.80, 0.32), 0.58 + 0.35 * fin.w_flare);
  }
  if (fin.is_sel > 0.2) {
    col = mix(col, vec3<f32>(1.0, 0.92, 0.48), 0.58);
  }
  let rgb = col * (glow + star * 0.95) + vec3<f32>(1.0, 0.98, 1.0) * (core * 1.25 + star * 0.55);
  let alpha = clamp((core + glow * 0.55 + star * 0.62) * fin.vis_flag, 0.0, 1.0);
  return vec4<f32>(rgb * alpha, alpha);
}
`;

const SLICE_WGSL = /* wgsl */ `
${COMMON_WGSL}

@group(0) @binding(1) var<storage, read> sverts: array<f32>;

struct SliceVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) wpos: vec3<f32>,
  @location(1) wnorm: vec3<f32>,
  @location(2) hue_id: f32,
  @location(3) body_idx: f32,
};

@vertex
fn vs_slice(@builtin(vertex_index) vidx: u32) -> SliceVOut {
  let o = vidx * 8u;
  let px = sverts[o];
  let py = sverts[o + 1u];
  let pz = sverts[o + 2u];
  let nx = sverts[o + 3u];
  let ny = sverts[o + 4u];
  let nz = sverts[o + 5u];
  let p = vec3<f32>(px, py, pz);
  let n_raw = vec3<f32>(nx, ny, nz);
  let n_len = length(n_raw);

  var res: SliceVOut;
  res.pos = u.vp * vec4<f32>(p, 1.0);
  res.wpos = p;
  res.wnorm = select(vec3<f32>(0.0, 1.0, 0.0), n_raw / max(n_len, 1e-6), n_len > 1e-5);
  res.hue_id = sverts[o + 6u];
  res.body_idx = sverts[o + 7u];
  return res;
}

@fragment
fn fs_slice(fin: SliceVOut) -> @location(0) vec4<f32> {
  let vd = normalize(u.cam_time.xyz - fin.wpos);
  var n = normalize(fin.wnorm);
  if (dot(n, vd) < 0.0) {
    n = -n;
  }

  let ws = u.hyper_p.y;
  let wb = max(u.hyper_p.z, 0.5);
  let tint = w_depth_color(ws / wb, fin.hue_id);
  let gold = vec3<f32>(1.00, 0.80, 0.34);
  let cyan = vec3<f32>(0.14, 0.94, 1.00);

  let l_key = normalize(vec3<f32>(0.55, 0.82, 0.25));
  let l_fill = normalize(vec3<f32>(-0.68, 0.28, -0.56));
  let l_rim = normalize(vec3<f32>(0.15, -0.45, -0.88));
  let diff_k = max(dot(n, l_key), 0.0);
  let diff_f = max(dot(n, l_fill), 0.0);
  let diff_r = max(dot(n, l_rim), 0.0);

  let hv = normalize(l_key + vd);
  let spec = pow(max(dot(n, hv), 0.0), 56.0);
  let ndv = clamp(dot(n, vd), 0.0, 1.0);
  let fres = pow(1.0 - ndv, 2.5);

  // Luminous stained-crystal PBR materializing out of the 4th dimension
  let crystal_core = mix(vec3<f32>(0.09, 0.11, 0.26), tint, 0.62);
  let sss = pow(clamp(dot(-vd, l_key) * 0.5 + 0.5, 0.0, 1.0), 2.0) * 0.28;
  var col = crystal_core * (0.30 + 0.72 * diff_k + 0.32 * diff_f + 0.22 * diff_r + sss);
  col += vec3<f32>(1.00, 0.98, 0.92) * spec * 0.92;

  let rim_col = mix(cyan, gold, clamp(sin(dot(n, vec3<f32>(1.7, 2.1, 1.3)) + u.cam_time.w * 0.7) * 0.5 + 0.5, 0.0, 1.0));
  col += mix(tint, rim_col, 0.62) * fres * 1.15;

  // Bright electric-cyan / gold stained-glass seam contour
  let n_grad = length(dpdx(n)) + length(dpdy(n));
  col += mix(cyan, gold, 0.42) * smoothstep(0.10, 0.78, n_grad) * 0.72;

  return vec4<f32>(col, 1.0);
}
`;

const SPRING_WGSL = /* wgsl */ `
${COMMON_WGSL}

@group(0) @binding(1) var<storage, read> springs: array<f32>;

struct SpringVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) side: f32,
  @location(1) along: f32,
  @location(2) strain: f32,
  @location(3) vis_flag: f32,
};

@vertex
fn vs_spring(
  @builtin(vertex_index) vidx: u32,
  @builtin(instance_index) inst: u32
) -> SpringVOut {
  var res: SpringVOut;
  res.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
  res.side = 0.0;
  res.along = 0.0;
  res.strain = 0.0;
  res.vis_flag = 0.0;

  let o = inst * 12u;
  if (springs[o + 9u] < 0.5) {
    return res;
  }

  let cw = u.hyper_p.x;
  let pa4 = vec4<f32>(springs[o], springs[o + 1u], springs[o + 2u], springs[o + 3u]);
  let pb4 = vec4<f32>(springs[o + 4u], springs[o + 5u], springs[o + 6u], springs[o + 7u]);
  let pa_obs = world4_to_obs4(pa4);
  let pb_obs = world4_to_obs4(pb4);
  let pa = obs4_to_3(pa_obs, cw);
  let pb = obs4_to_3(pb_obs, cw);

  let ca = u.vp * vec4<f32>(pa, 1.0);
  let cb = u.vp * vec4<f32>(pb, 1.0);
  if (ca.w <= 0.08 || cb.w <= 0.08) {
    return res;
  }

  var t_vals = array<f32, 6>(0.0, 1.0, 0.0, 1.0, 1.0, 0.0);
  var s_vals = array<f32, 6>(-1.0, -1.0, 1.0, -1.0, 1.0, 1.0);
  let t = t_vals[vidx];
  let s = s_vals[vidx];

  let vw = max(u.view_p.x, 1.0);
  let vh = max(u.view_p.y, 1.0);
  let aspect = vw / vh;
  let ndc_a = ca.xy / ca.w;
  let ndc_b = cb.xy / cb.w;
  let delta = (ndc_b - ndc_a) * vec2<f32>(aspect, 1.0);
  let dlen = length(delta);
  let dir = select(vec2<f32>(1.0, 0.0), delta / max(dlen, 1e-5), dlen > 1e-5);
  let perp = vec2<f32>(-dir.y, dir.x);

  let strain = clamp(springs[o + 8u], -1.0, 2.5);
  let w_obs = mix(pa_obs.w, pb_obs.w, t);
  let half_px = 4.6 + clamp(abs(strain), 0.0, 1.0) * 2.5;
  let off_ndc = vec2<f32>(perp.x / aspect, perp.y) * (half_px * 2.0 / vh);

  var cp = mix(ca, cb, t);
  cp.x += off_ndc.x * s * cp.w;
  cp.y += off_ndc.y * s * cp.w;

  res.pos = cp;
  res.side = s;
  res.along = t;
  res.strain = strain;
  res.vis_flag = smoothstep(0.18, 0.90, cw - w_obs);
  return res;
}

@fragment
fn fs_spring(fin: SpringVOut) -> @location(0) vec4<f32> {
  if (fin.vis_flag < 0.05) {
    discard;
  }
  let coil = 0.72 + 0.28 * sin(fin.along * 42.0 - u.cam_time.w * 4.8);
  let ad = abs(fin.side);
  let core = exp(-ad * ad * 9.0) * coil;
  let halo = exp(-ad * ad * 2.2) * 0.60;
  let st = clamp(abs(fin.strain), 0.0, 1.0);
  let col_calm = vec3<f32>(0.18, 0.90, 1.00);
  let col_mid = vec3<f32>(1.00, 0.76, 0.28);
  let col_hot = vec3<f32>(1.00, 0.28, 0.66);
  var col = mix(col_calm, col_mid, smoothstep(0.0, 0.55, st));
  col = mix(col, col_hot, smoothstep(0.45, 1.0, st));
  let rgb = col * halo + mix(col, vec3<f32>(1.0), 0.72) * core;
  let alpha = clamp((core * 0.95 + halo * 0.48) * fin.vis_flag, 0.0, 1.0);
  return vec4<f32>(rgb * alpha, alpha);
}
`;

export class TesseractWebGPURenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.adapter = null;
    this.device = null;
    this.context = null;
    this.format = 'bgra8unorm';
    this.sampleCount = 4;
    this.width = 0;
    this.height = 0;
    this.depthTex = null;
    this.msaaTex = null;
    this.uniformBuf = null;
    this.uniformArr = new Float32Array(UNIFORM_FLOATS);

    this.bodySlot = null;
    this.springSlot = null;
    this.sliceSlot = null;
    this.hopfPack = null;
    this.latPack = null;

    // 3-frame Phase Echo ring buffer for ethereal prismatic trails on dynamic bodies
    this.echoSlots = [];
    this.echoCounts = [0, 0, 0];
    this.echoCpuBufs = [null, null, null];
    this.echoHead = 0;
    this.echoFrameCounter = 0;
    this.bgEchoes = [];

    this.shapes = [];
    this.disposed = false;
  }

  async init() {
    if (!navigator.gpu) throw new Error('WebGPU is not supported in this browser.');
    this.adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!this.adapter) this.adapter = await navigator.gpu.requestAdapter();
    if (!this.adapter) throw new Error('No WebGPU adapter found.');

    this.device = await this.adapter.requestDevice({ label: 'tesseract-4d-device' });
    this.context = this.canvas.getContext('webgpu');
    if (!this.context) throw new Error('Failed to create WebGPU canvas context.');
    this.format = navigator.gpu.getPreferredCanvasFormat();

    this.context.configure({
      device: this.device,
      format: this.format,
      alphaMode: 'opaque',
    });

    this.device.addEventListener?.('uncapturederror', (ev) => {
      console.error('[Tesseract WebGPU error]', ev.error?.message || ev.error);
    });

    this.sampleCount = 4;
    try {
      await this._buildPipelines(4);
    } catch (err) {
      console.warn('[Tesseract WebGPU] 4x MSAA fallback to 1x:', err?.message || err);
      this.sampleCount = 1;
      await this._buildPipelines(1);
    }

    this.resize();
  }

  async _buildPipelines(sampleCount) {
    const d = this.device;
    const ms = { count: sampleCount };

    if (!this.uniformBuf) {
      this.uniformBuf = d.createBuffer({
        label: 'tess-uniforms',
        size: UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    }
    if (!this.bodySlot) this.bodySlot = makeStorageSlot(d, 'tess-bodies');
    if (!this.springSlot) this.springSlot = makeStorageSlot(d, 'tess-springs');
    if (!this.sliceSlot) this.sliceSlot = makeStorageSlot(d, 'tess-slice-verts');
    if (this.echoSlots.length === 0) {
      for (let i = 0; i < ECHO_SLOT_COUNT; i++) {
        this.echoSlots.push(makeStorageSlot(d, `tess-echo-${i}`));
      }
    }
    if (!this.hopfPack) this.hopfPack = buildHopfFibrationBuffer(d);
    if (!this.latPack) this.latPack = buildLatticeBuffer(d);

    this.bglUniform = d.createBindGroupLayout({
      label: 'tess-bgl-u',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.bglStorage = d.createBindGroupLayout({
      label: 'tess-bgl-storage',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      ],
    });
    this.bglShape = d.createBindGroupLayout({
      label: 'tess-bgl-shape',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });

    this.bgUniform = d.createBindGroup({
      layout: this.bglUniform,
      entries: [{ binding: 0, resource: { buffer: this.uniformBuf } }],
    });

    this.bgHopf = d.createBindGroup({
      layout: this.bglStorage,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this.hopfPack.buffer } },
      ],
    });
    this.bgLat = d.createBindGroup({
      layout: this.bglStorage,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this.latPack.buffer } },
      ],
    });

    if (this.shapes.length === 0) {
      const specs = [
        [SHAPE_TESSERACT, buildTesseract()],
        [SHAPE_HYPERSPHERE, buildHypersphere()],
        [SHAPE_ORTHOPLEX, buildOrthoplex()],
        [SHAPE_SIMPLEX, buildSimplex()],
        [SHAPE_CELL24, buildCell24()],
      ];
      for (const [id, poly] of specs) {
        const pack = packShapeBuffers(d, id, poly);
        pack.bgFace = d.createBindGroup({
          layout: this.bglShape,
          entries: [
            { binding: 0, resource: { buffer: pack.cfgBuf } },
            { binding: 1, resource: { buffer: pack.faceBuf } },
          ],
        });
        pack.bgEdge = d.createBindGroup({
          layout: this.bglShape,
          entries: [
            { binding: 0, resource: { buffer: pack.cfgBuf } },
            { binding: 1, resource: { buffer: pack.edgeBuf } },
          ],
        });
        pack.bgNode = d.createBindGroup({
          layout: this.bglShape,
          entries: [
            { binding: 0, resource: { buffer: pack.cfgBuf } },
            { binding: 1, resource: { buffer: pack.nodeBuf } },
          ],
        });
        this.shapes.push(pack);
      }
    }

    this._rebuildStorageBindGroups();

    const skyMod = d.createShaderModule({ label: 'tess-sky', code: SKY_WGSL });
    this.skyPipe = d.createRenderPipeline({
      label: 'tess-sky-pipe',
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.bglUniform] }),
      vertex: { module: skyMod, entryPoint: 'vs_sky' },
      fragment: { module: skyMod, entryPoint: 'fs_sky', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
      multisample: ms,
    });

    const hopfMod = d.createShaderModule({ label: 'tess-hopf', code: HOPF_WGSL });
    this.hopfPipe = d.createRenderPipeline({
      label: 'tess-hopf-pipe',
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.bglStorage] }),
      vertex: { module: hopfMod, entryPoint: 'vs_hopf' },
      fragment: { module: hopfMod, entryPoint: 'fs_hopf', targets: [{ format: this.format, blend: ADDITIVE_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
      multisample: ms,
    });

    const latMod = d.createShaderModule({ label: 'tess-lat', code: LATTICE_WGSL });
    this.latPipe = d.createRenderPipeline({
      label: 'tess-lat-pipe',
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.bglStorage] }),
      vertex: { module: latMod, entryPoint: 'vs_lat' },
      fragment: { module: latMod, entryPoint: 'fs_lat', targets: [{ format: this.format, blend: ADDITIVE_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: ms,
    });

    const floorMod = d.createShaderModule({ label: 'tess-floor', code: FLOOR_WGSL });
    this.floorPipe = d.createRenderPipeline({
      label: 'tess-floor-pipe',
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.bglStorage] }),
      vertex: { module: floorMod, entryPoint: 'vs_floor' },
      fragment: { module: floorMod, entryPoint: 'fs_floor', targets: [{ format: this.format, blend: ALPHA_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: ms,
    });

    const sliceMod = d.createShaderModule({ label: 'tess-slice', code: SLICE_WGSL });
    this.slicePipe = d.createRenderPipeline({
      label: 'tess-slice-pipe',
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.bglStorage] }),
      vertex: { module: sliceMod, entryPoint: 'vs_slice' },
      fragment: { module: sliceMod, entryPoint: 'fs_slice', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const shapePipeLayout = d.createPipelineLayout({ bindGroupLayouts: [this.bglStorage, this.bglShape] });

    const faceMod = d.createShaderModule({ label: 'tess-face', code: FACE_WGSL });
    this.facePipe = d.createRenderPipeline({
      label: 'tess-face-pipe',
      layout: shapePipeLayout,
      vertex: { module: faceMod, entryPoint: 'vs_face' },
      fragment: { module: faceMod, entryPoint: 'fs_face', targets: [{ format: this.format, blend: ALPHA_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: ms,
    });

    const echoMod = d.createShaderModule({ label: 'tess-echo', code: ECHO_WGSL });
    this.echoPipe = d.createRenderPipeline({
      label: 'tess-echo-pipe',
      layout: shapePipeLayout,
      vertex: { module: echoMod, entryPoint: 'vs_echo' },
      fragment: { module: echoMod, entryPoint: 'fs_echo', targets: [{ format: this.format, blend: ADDITIVE_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: ms,
    });

    const edgeMod = d.createShaderModule({ label: 'tess-edge', code: EDGE_WGSL });
    this.edgePipe = d.createRenderPipeline({
      label: 'tess-edge-pipe',
      layout: shapePipeLayout,
      vertex: { module: edgeMod, entryPoint: 'vs_edge' },
      fragment: { module: edgeMod, entryPoint: 'fs_edge', targets: [{ format: this.format, blend: ADDITIVE_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: ms,
    });

    const nodeMod = d.createShaderModule({ label: 'tess-node', code: NODE_WGSL });
    this.nodePipe = d.createRenderPipeline({
      label: 'tess-node-pipe',
      layout: shapePipeLayout,
      vertex: { module: nodeMod, entryPoint: 'vs_node' },
      fragment: { module: nodeMod, entryPoint: 'fs_node', targets: [{ format: this.format, blend: ADDITIVE_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: ms,
    });

    const springMod = d.createShaderModule({ label: 'tess-spring', code: SPRING_WGSL });
    this.springPipe = d.createRenderPipeline({
      label: 'tess-spring-pipe',
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.bglStorage] }),
      vertex: { module: springMod, entryPoint: 'vs_spring' },
      fragment: { module: springMod, entryPoint: 'fs_spring', targets: [{ format: this.format, blend: ADDITIVE_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: ms,
    });
  }

  _rebuildStorageBindGroups() {
    const mk = (slot) => this.device.createBindGroup({
      layout: this.bglStorage,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: slot.buffer } },
      ],
    });
    this.bgBodies = mk(this.bodySlot);
    this.bgSprings = mk(this.springSlot);
    this.bgSlice = mk(this.sliceSlot);
    this.bgEchoes = this.echoSlots.map((slot) => mk(slot));
  }

  clearEchoes() {
    this.echoCounts = [0, 0, 0];
    this.echoFrameCounter = 0;
  }

  resize() {
    if (!this.device || !this.canvas || this.disposed) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.floor((rect.width || this.canvas.width || 1) * dpr));
    const h = Math.max(1, Math.floor((rect.height || this.canvas.height || 1) * dpr));
    if (w === this.width && h === this.height && this.depthTex) return;

    this.width = w;
    this.height = h;
    this.canvas.width = w;
    this.canvas.height = h;

    if (this.depthTex) this.depthTex.destroy();
    if (this.msaaTex) this.msaaTex.destroy();

    this.depthTex = this.device.createTexture({
      label: 'tess-depth',
      size: [w, h],
      sampleCount: this.sampleCount,
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });

    if (this.sampleCount > 1) {
      this.msaaTex = this.device.createTexture({
        label: 'tess-msaa',
        size: [w, h],
        sampleCount: this.sampleCount,
        format: this.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
    } else {
      this.msaaTex = null;
    }
  }

  _updateEchoes(bodies, bCount, showEchoes, paused) {
    if (!showEchoes || bCount <= 0 || !bodies) return false;
    if (!paused) {
      this.echoFrameCounter += 1;
    }
    const shouldCapture = !paused && (this.echoFrameCounter % ECHO_CAPTURE_INTERVAL === 0);
    let rebuildBg = false;

    if (shouldCapture) {
      const needed = bCount * BODY4_STRIDE;
      const slotIdx = this.echoHead;
      if (!this.echoCpuBufs[slotIdx] || this.echoCpuBufs[slotIdx].length < needed) {
        this.echoCpuBufs[slotIdx] = new Float32Array(nextPow2(needed));
      }
      const dst = this.echoCpuBufs[slotIdx];
      const avail = Math.min(needed, bodies.length);
      dst.set(bodies.subarray(0, avail));
      this.echoCounts[slotIdx] = Math.floor(avail / BODY4_STRIDE);
      this.echoHead = (this.echoHead + 1) % ECHO_SLOT_COUNT;
    }

    // Upload age-weighted fade factor into lane +20 of each stored echo snapshot
    for (let age = 0; age < ECHO_SLOT_COUNT; age++) {
      // age = 0 oldest, age = 2 newest
      const slotIdx = (this.echoHead + age) % ECHO_SLOT_COUNT;
      const cnt = this.echoCounts[slotIdx];
      const cpu = this.echoCpuBufs[slotIdx];
      if (cnt <= 0 || !cpu) continue;
      const strength = (age + 1) / ECHO_SLOT_COUNT; // 0.33, 0.67, 1.0
      for (let i = 0; i < cnt; i++) {
        const o = i * BODY4_STRIDE;
        cpu[o + 20] = Math.round(cpu[o + 17]) === ROLE_MONOLITH ? 0.0 : strength;
      }
      const needed = cnt * BODY4_STRIDE;
      if (ensureStorageSlot(this.device, this.echoSlots[slotIdx], needed)) rebuildBg = true;
      writeFloatSlice(this.device, this.echoSlots[slotIdx], cpu, needed);
    }

    return rebuildBg;
  }

  render({
    viewProj,
    invViewProj,
    camPos,
    time = 0,
    camW = 3.8,
    wSlice = 0.0,
    wBound = 2.4,
    viewMode = VIEW_MODE_BOTH,
    bodies = null,
    bodyCount = 0,
    springs = null,
    springCount = 0,
    sliceVerts = null,
    sliceVertCount = 0,
    selectedEntityId = -1,
    camQL = null,
    camQR = null,
    observerW = 0.0,
    showLattice = true,
    showHopf = true,
    showEchoes = true,
    paused = false,
  } = {}) {
    if (this.disposed || !this.device || !this.context) return;
    if (!viewProj || !invViewProj || !camPos) return;

    this.resize();
    if (!this.depthTex || this.width <= 0 || this.height <= 0) return;

    const bCount = Math.max(0, bodyCount | 0);
    const spCount = Math.max(0, springCount | 0);
    const slCount = Math.max(0, sliceVertCount | 0);

    const ua = this.uniformArr;
    ua.set(viewProj, 0);
    ua.set(invViewProj, 16);
    ua[32] = finiteOr(camPos[0], 0);
    ua[33] = finiteOr(camPos[1], 2.2);
    ua[34] = finiteOr(camPos[2], 6.0);
    ua[35] = finiteOr(time, 0);
    ua[36] = Math.max(1.2, finiteOr(camW, 3.8));
    ua[37] = finiteOr(wSlice, 0);
    ua[38] = Math.max(0.5, finiteOr(wBound, 2.4));
    ua[39] = viewMode | 0;
    ua[40] = Number.isFinite(selectedEntityId) ? selectedEntityId : -1;
    ua[41] = bCount;
    ua[42] = spCount;
    ua[43] = slCount;
    ua[44] = this.width;
    ua[45] = this.height;
    ua[46] = 1.0 / Math.max(1, this.width);
    ua[47] = 1.0 / Math.max(1, this.height);

    // 4D observer camera double-quaternion rotor
    ua[48] = camQL ? finiteOr(camQL[0], 0) : 0;
    ua[49] = camQL ? finiteOr(camQL[1], 0) : 0;
    ua[50] = camQL ? finiteOr(camQL[2], 0) : 0;
    ua[51] = camQL ? finiteOr(camQL[3], 1) : 1;
    ua[52] = camQR ? finiteOr(camQR[0], 0) : 0;
    ua[53] = camQR ? finiteOr(camQR[1], 0) : 0;
    ua[54] = camQR ? finiteOr(camQR[2], 0) : 0;
    ua[55] = camQR ? finiteOr(camQR[3], 1) : 1;

    ua[56] = finiteOr(observerW, 0);
    ua[57] = showLattice ? 1.0 : 0.0;
    ua[58] = showHopf ? 1.0 : 0.0;
    ua[59] = showEchoes ? 1.0 : 0.0;

    this.device.queue.writeBuffer(this.uniformBuf, 0, ua.buffer, ua.byteOffset, UNIFORM_BYTES);

    let rebuildBg = false;
    if (bCount > 0 && bodies) {
      const needed = bCount * BODY4_STRIDE;
      if (ensureStorageSlot(this.device, this.bodySlot, needed)) rebuildBg = true;
      writeFloatSlice(this.device, this.bodySlot, bodies, needed);
    }
    if (spCount > 0 && springs) {
      const needed = spCount * SPRING4_STRIDE;
      if (ensureStorageSlot(this.device, this.springSlot, needed)) rebuildBg = true;
      writeFloatSlice(this.device, this.springSlot, springs, needed);
    }
    if (slCount > 0 && sliceVerts) {
      const needed = slCount * SLICE_VERT_STRIDE;
      if (ensureStorageSlot(this.device, this.sliceSlot, needed)) rebuildBg = true;
      writeFloatSlice(this.device, this.sliceSlot, sliceVerts, needed);
    }
    if (this._updateEchoes(bodies, bCount, showEchoes, paused)) rebuildBg = true;
    if (rebuildBg) this._rebuildStorageBindGroups();

    const swapView = this.context.getCurrentTexture().createView();
    const colorAttachment = this.msaaTex
      ? {
          view: this.msaaTex.createView(),
          resolveTarget: swapView,
          clearValue: { r: 0.008, g: 0.010, b: 0.036, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'discard',
        }
      : {
          view: swapView,
          clearValue: { r: 0.008, g: 0.010, b: 0.036, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        };

    const encoder = this.device.createCommandEncoder({ label: 'tess-frame' });
    const rp = encoder.beginRenderPass({
      label: 'tess-main-pass',
      colorAttachments: [colorAttachment],
      depthStencilAttachment: {
        view: this.depthTex.createView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    });

    // Pass 1: Surreal S^3 cosmic aurora sky & multi-scale twinkling starfield
    rp.setPipeline(this.skyPipe);
    rp.setBindGroup(0, this.bgUniform);
    rp.draw(3, 1, 0, 0);

    // Pass 2: Exact 4D Hopf fibration aurora (48 linked Villarceau circles on S^3)
    if (showHopf && this.hopfPack && this.hopfPack.segCount > 0) {
      rp.setPipeline(this.hopfPipe);
      rp.setBindGroup(0, this.bgHopf);
      rp.draw(6, this.hopfPack.segCount, 0, 0);
    }

    // Pass 3: 4D Hyper-Cathedral lattice (floor 3D-volume + outer 32 hyper-ribs + w_slice cube)
    if (showLattice && this.latPack && this.latPack.segCount > 0) {
      rp.setPipeline(this.latPipe);
      rp.setBindGroup(0, this.bgLat);
      rp.draw(6, this.latPack.segCount, 0, 0);
    }

    // Subtle dark reflective grounding veil so the 4D lattice shines right through/below the floor
    rp.setPipeline(this.floorPipe);
    rp.setBindGroup(0, this.bgBodies);
    rp.draw(6, 1, 0, 0);

    const drawSlice = viewMode !== VIEW_MODE_PROJ;
    const drawProj = viewMode !== VIEW_MODE_SLICE;

    // Pass 4: Phase Echoes (3-frame ethereal chromatic trails behind dynamic bodies)
    if (drawProj && showEchoes) {
      rp.setPipeline(this.echoPipe);
      for (let age = 0; age < ECHO_SLOT_COUNT; age++) {
        const slotIdx = (this.echoHead + age) % ECHO_SLOT_COUNT;
        const cnt = this.echoCounts[slotIdx];
        if (cnt <= 0) continue;
        rp.setBindGroup(0, this.bgEchoes[slotIdx]);
        for (const sh of this.shapes) {
          if (sh.edgeCount <= 0) continue;
          rp.setBindGroup(1, sh.bgEdge);
          rp.draw(sh.edgeCount * 6, cnt, 0, 0);
        }
      }
    }

    // Pass 5: Oriented live 3D cross-section solid (crystalline Fresnel PBR)
    if (drawSlice && slCount >= 3 && sliceVerts) {
      rp.setPipeline(this.slicePipe);
      rp.setBindGroup(0, this.bgSlice);
      rp.draw(slCount, 1, 0, 0);
    }

    // Pass 6: Polytope iridescent glass faces, dual-layer radiant beams, star-burst vertex nodes
    if (drawProj && bCount > 0 && bodies) {
      rp.setPipeline(this.facePipe);
      rp.setBindGroup(0, this.bgBodies);
      for (const sh of this.shapes) {
        if (sh.faceTriCount <= 0) continue;
        rp.setBindGroup(1, sh.bgFace);
        rp.draw(sh.faceTriCount * 3, bCount, 0, 0);
      }

      rp.setPipeline(this.edgePipe);
      rp.setBindGroup(0, this.bgBodies);
      for (const sh of this.shapes) {
        if (sh.edgeCount <= 0) continue;
        rp.setBindGroup(1, sh.bgEdge);
        rp.draw(sh.edgeCount * 6, bCount, 0, 0);
      }

      rp.setPipeline(this.nodePipe);
      rp.setBindGroup(0, this.bgBodies);
      for (const sh of this.shapes) {
        if (sh.nodeCount <= 0) continue;
        rp.setBindGroup(1, sh.bgNode);
        rp.draw(sh.nodeCount * 6, bCount, 0, 0);
      }
    }

    // Pass 7: 4D spring tethers transformed through observer 4D camera
    if (drawProj && spCount > 0 && springs) {
      rp.setPipeline(this.springPipe);
      rp.setBindGroup(0, this.bgSprings);
      rp.draw(6, spCount, 0, 0);
    }

    rp.end();
    this.device.queue.submit([encoder.finish()]);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const d = (res) => {
      if (res && typeof res.destroy === 'function') res.destroy();
    };
    d(this.depthTex);
    d(this.msaaTex);
    d(this.uniformBuf);
    d(this.bodySlot?.buffer);
    d(this.springSlot?.buffer);
    d(this.sliceSlot?.buffer);
    d(this.hopfPack?.buffer);
    d(this.latPack?.buffer);
    for (const slot of this.echoSlots) {
      d(slot?.buffer);
    }
    this.echoSlots = [];
    this.echoCpuBufs = [];
    this.bgEchoes = [];
    for (const sh of this.shapes) {
      d(sh.cfgBuf);
      d(sh.nodeBuf);
      d(sh.edgeBuf);
      d(sh.faceBuf);
    }
    this.shapes = [];
    this.depthTex = null;
    this.msaaTex = null;
    this.uniformBuf = null;
    this.bodySlot = null;
    this.springSlot = null;
    this.sliceSlot = null;
    this.hopfPack = null;
    this.latPack = null;
    if (this.device && typeof this.device.destroy === 'function') {
      this.device.destroy();
    }
    this.device = null;
    this.context = null;
  }
}
