// Flock 3D — Zero-dependency WebGPU Renderer for cells ECS Murmuration
// Matches examples/flock/sim.blood ABI_VERSION = 1 strides byte-for-byte.

import {
  BIRD_STRIDE,
  TREE_SEG_STRIDE,
  TELEMETRY_LEN,
  FISH_STRIDE,
  FISHER_LEN,
  ISLAND_RX,
  ISLAND_RZ,
  BOAT_POS,
  BOAT_YAW,
  BOBBER_WORLD,
  LANTERN_WORLD,
} from './flock_constants.js';
import { FlockAAAPipeline } from './flock_webgpu_aaa.js';

export {
  BIRD_STRIDE,
  TREE_SEG_STRIDE,
  TELEMETRY_LEN,
  FISH_STRIDE,
  FISHER_LEN,
  ISLAND_RX,
  ISLAND_RZ,
  BOAT_POS,
  BOAT_YAW,
  BOBBER_WORLD,
  LANTERN_WORLD,
};

const PI = Math.PI;

// Uniform layout: 60 floats = 240 bytes (16-byte aligned)
// [0..15]  viewProj (mat4)
// [16..31] invViewProj (mat4)
// [32..35] cameraPos (xyz), time (w)
// [36..39] sunDir (xyz), hawkActive (w)
// [40..43] viewport (w, h), fogDensity, followBirdIdx
// [44..47] fisherA (rodBend, bobberY, armPose, splashPulse)
// [48..51] fisherB (bobberX, bobberZ, splashX, splashZ)
// [52..55] flightFx (speedFx, diveFx, windX, windZ)
// [56..59] flightVel (relVelX, relVelY, relVelZ, streakAlpha)
const UNIFORM_FLOATS = 60;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;

const MIN_BUFFER_FLOATS = 32;

const ALPHA_BLEND = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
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

function islandCoastScale(theta) {
  return (
    1.0
    + 0.16 * Math.sin(theta * 2.0 + 0.55)
    + 0.12 * Math.cos(theta * 3.0 - 0.85)
    - 0.08 * Math.sin(theta * 4.0 + 1.4)
    + 0.055 * Math.cos(theta * 5.0 + 0.3)
    + 0.035 * Math.sin(theta * 7.0 - 1.1)
  );
}

export function islandHeight(x, z) {
  const nx = x / ISLAND_RX;
  const nz = z / ISLAND_RZ;
  const theta = Math.atan2(nz, nx);
  const coast = islandCoastScale(theta);
  const r = Math.sqrt(nx * nx + nz * nz) / coast;
  if (r >= 1.0) return 0.0;
  const omr2 = 1.0 - r * r;
  const bank = omr2 * Math.sqrt(omr2);

  const dx1 = (x + 12.0) / 17.0;
  const dz1 = (z + 2.0) / 9.5;
  const knollA = 1.45 / (1.0 + (dx1 * dx1 + dz1 * dz1) * 1.4);

  const dx2 = (x - 16.0) / 14.5;
  const dz2 = (z - 3.0) / 8.5;
  const knollB = 1.05 / (1.0 + (dx2 * dx2 + dz2 * dz2) * 1.4);

  const ridge =
    1.0
    + 0.16 * Math.sin(x * 0.11 + 0.5) * Math.cos(z * 0.16 - 0.3)
    + 0.09 * Math.cos(x * 0.23 - z * 0.19 + 1.1)
    + 0.05 * Math.sin(x * 0.42 + z * 0.35);

  return Math.max(0.0, (2.25 * bank + (knollA + knollB) * omr2) * ridge);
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
  const old = slot.buffer;
  slot.buffer = device.createBuffer({
    label: slot.label,
    size: nextFloats * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  slot.floats = nextFloats;
  if (old && typeof old.destroy === 'function') old.destroy();
  return true;
}

// ── Geometry Generators ──────────────────────────────────────────────────────

function buildBranchCylinderMesh(sides = 6) {
  // Unit cylinder along +Y from 0..1 with taper flag in attribute `t`
  const verts = [];
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * PI * 2;
    const a1 = ((i + 1) / sides) * PI * 2;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    // Two triangles per quad: (posAngle.xy, t)
    verts.push(c0, s0, 0, c1, s1, 0, c1, s1, 1);
    verts.push(c0, s0, 0, c1, s1, 1, c0, s0, 1);
  }
  return new Float32Array(verts);
}

function buildBirdMesh() {
  // Sleek 3D starling silhouette (~58 triangles, double-sided wings & tail).
  // Local space: +Z forward, +Y up, +X right.
  // Total local wingspan = 1.15 (+/-0.575) so combined with sim pscale 0.44..0.64
  // actual wingspan is ~0.50-0.74m.
  // Vertex format: [x, y, z, jointWeight, wingSide, nx, ny, nz]
  // jointWeight: 0 = body/head/tail/root, 0.38 = wrist, 0.72 = mid-wing, 1.0 = wingtip
  // wingSide: -1 left, +1 right, 0 center
  const out = [];
  const norm3 = (x, y, z) => {
    const l = Math.hypot(x, y, z) || 1;
    return [x / l, y / l, z / l];
  };
  const pushTri = (a, b, c) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const [nx, ny, nz] = norm3(
      uy * vz - uz * vy,
      uz * vx - ux * vz,
      ux * vy - uy * vx,
    );
    for (const p of [a, b, c]) {
      out.push(p[0], p[1], p[2], p[3], p[4], nx, ny, nz);
    }
  };
  const pushTriSmooth = (a, na, b, nb, c, nc) => {
    const verts = [[a, na], [b, nb], [c, nc]];
    for (const [p, n] of verts) {
      out.push(p[0], p[1], p[2], p[3], p[4], n[0], n[1], n[2]);
    }
  };

  // Streamlined torso: slender sharp beak -> rounded head -> slim neck -> full chest -> tapering rump (32 tris)
  const beak = [0.0, 0.012, 0.37, 0, 0];

  const hTop = [0.0, 0.048, 0.25, 0, 0];
  const hBot = [0.0, -0.010, 0.25, 0, 0];
  const hL   = [-0.028, 0.017, 0.245, 0, 0];
  const hR   = [0.028, 0.017, 0.245, 0, 0];

  const nTop = [0.0, 0.068, 0.165, 0, 0];
  const nBot = [0.0, -0.024, 0.165, 0, 0];
  const nL   = [-0.040, 0.019, 0.16, 0, 0];
  const nR   = [0.040, 0.019, 0.16, 0, 0];

  const cTop = [0.0, 0.072, 0.025, 0, 0];
  const cBot = [0.0, -0.056, 0.025, 0, 0];
  const cL   = [-0.064, 0.010, 0.025, 0, 0];
  const cR   = [0.064, 0.010, 0.025, 0, 0];

  const wTop = [0.0, 0.046, -0.105, 0, 0];
  const wBot = [0.0, -0.030, -0.105, 0, 0];
  const wL   = [-0.040, 0.008, -0.105, 0, 0];
  const wR   = [0.040, 0.008, -0.105, 0, 0];

  const rump = [0.0, 0.020, -0.22, 0, 0];

  // Beak cone (4 tris)
  pushTri(beak, hR, hTop);
  pushTri(beak, hTop, hL);
  pushTri(beak, hL, hBot);
  pushTri(beak, hBot, hR);

  // Head -> Neck (8 tris)
  pushTri(hTop, hR, nR); pushTri(hTop, nR, nTop);
  pushTri(hL, hTop, nTop); pushTri(hL, nTop, nL);
  pushTri(hBot, hL, nL); pushTri(hBot, nL, nBot);
  pushTri(hR, hBot, nBot); pushTri(hR, nBot, nR);

  // Neck -> Chest (8 tris)
  pushTri(nTop, nR, cR); pushTri(nTop, cR, cTop);
  pushTri(nL, nTop, cTop); pushTri(nL, cTop, cL);
  pushTri(nBot, nL, cL); pushTri(nBot, cL, cBot);
  pushTri(nR, nBot, cBot); pushTri(nR, cBot, cR);

  // Chest -> Waist (8 tris)
  pushTri(cTop, cR, wR); pushTri(cTop, wR, wTop);
  pushTri(cL, cTop, wTop); pushTri(cL, wTop, wL);
  pushTri(cBot, cL, wL); pushTri(cBot, wL, wBot);
  pushTri(cR, cBot, wBot); pushTri(cR, wBot, wR);

  // Waist -> Rump (4 tris)
  pushTri(wTop, wR, rump);
  pushTri(wL, wTop, rump);
  pushTri(wBot, wL, rump);
  pushTri(wR, wBot, rump);

  // Sleek 3-panel slightly fanned wedge tail (double-sided, 6 tris)
  const tRoot = [0.0, 0.018, -0.175, 0, 0];
  const tL  = [-0.078, 0.025, -0.355, 0, 0];
  const tML = [-0.028, 0.018, -0.388, 0, 0];
  const tMR = [0.028, 0.018, -0.388, 0, 0];
  const tR  = [0.078, 0.025, -0.355, 0, 0];
  const tUp = [0, 1, 0.08];
  const tDn = [0, -1, -0.08];
  const tnU = norm3(tUp[0], tUp[1], tUp[2]);
  const tnD = norm3(tDn[0], tDn[1], tDn[2]);

  pushTriSmooth(tRoot, tnU, tL, tnU, tML, tnU);
  pushTriSmooth(tRoot, tnU, tML, tnU, tMR, tnU);
  pushTriSmooth(tRoot, tnU, tMR, tnU, tR, tnU);
  pushTriSmooth(tRoot, tnD, tML, tnD, tL, tnD);
  pushTriSmooth(tRoot, tnD, tMR, tnD, tML, tnD);
  pushTriSmooth(tRoot, tnD, tR, tnD, tMR, tnD);

  // 3-segment curved swept-back cambered starling wings (10 tris per wing = 20 tris)
  // Root secondaries -> forward-curved carpal/wrist -> tapering mid-wing -> pointed swept tip
  const pushWing = (side) => {
    const shF  = [side * 0.046, 0.038,  0.132, 0.00, side];
    const shB  = [side * 0.040, 0.012, -0.095, 0.00, side];
    const wrF  = [side * 0.225, 0.056,  0.142, 0.38, side];
    const wrB  = [side * 0.215, 0.014, -0.088, 0.38, side];
    const midF = [side * 0.415, 0.046,  0.052, 0.72, side];
    const midB = [side * 0.375, 0.012, -0.118, 0.72, side];
    const tip  = [side * 0.575, 0.022, -0.135, 1.00, side];

    // Smooth airfoil camber normals (leading edge tilted slightly forward for warm dusk rim wrap)
    const nShFU  = norm3(side * 0.08, 0.92,  0.38);
    const nShBU  = norm3(side * 0.06, 0.98, -0.18);
    const nWrFU  = norm3(side * 0.14, 0.92,  0.36);
    const nWrBU  = norm3(side * 0.10, 0.98, -0.16);
    const nMidFU = norm3(side * 0.22, 0.90,  0.36);
    const nMidBU = norm3(side * 0.18, 0.97, -0.16);
    const nTipU  = norm3(side * 0.36, 0.91,  0.18);

    const nShFD  = [-nShFU[0], -nShFU[1], -nShFU[2]];
    const nShBD  = [-nShBU[0], -nShBU[1], -nShBU[2]];
    const nWrFD  = [-nWrFU[0], -nWrFU[1], -nWrFU[2]];
    const nWrBD  = [-nWrBU[0], -nWrBU[1], -nWrBU[2]];
    const nMidFD = [-nMidFU[0], -nMidFU[1], -nMidFU[2]];
    const nMidBD = [-nMidBU[0], -nMidBU[1], -nMidBU[2]];
    const nTipD  = [-nTipU[0], -nTipU[1], -nTipU[2]];

    if (side > 0) {
      // Top surface
      pushTriSmooth(shF, nShFU, wrF, nWrFU, wrB, nWrBU);
      pushTriSmooth(shF, nShFU, wrB, nWrBU, shB, nShBU);
      pushTriSmooth(wrF, nWrFU, midF, nMidFU, midB, nMidBU);
      pushTriSmooth(wrF, nWrFU, midB, nMidBU, wrB, nWrBU);
      pushTriSmooth(midF, nMidFU, tip, nTipU, midB, nMidBU);
      // Bottom surface
      pushTriSmooth(shF, nShFD, wrB, nWrBD, wrF, nWrFD);
      pushTriSmooth(shF, nShFD, shB, nShBD, wrB, nWrBD);
      pushTriSmooth(wrF, nWrFD, midB, nMidBD, midF, nMidFD);
      pushTriSmooth(wrF, nWrFD, wrB, nWrBD, midB, nMidBD);
      pushTriSmooth(midF, nMidFD, midB, nMidBD, tip, nTipD);
    } else {
      // Top surface (mirrored winding)
      pushTriSmooth(shF, nShFU, wrB, nWrBU, wrF, nWrFU);
      pushTriSmooth(shF, nShFU, shB, nShBU, wrB, nWrBU);
      pushTriSmooth(wrF, nWrFU, midB, nMidBU, midF, nMidFU);
      pushTriSmooth(wrF, nWrFU, wrB, nWrBU, midB, nMidBU);
      pushTriSmooth(midF, nMidFU, midB, nMidBU, tip, nTipU);
      // Bottom surface
      pushTriSmooth(shF, nShFD, wrF, nWrFD, wrB, nWrBD);
      pushTriSmooth(shF, nShFD, wrB, nWrBD, shB, nShBD);
      pushTriSmooth(wrF, nWrFD, midF, nMidFD, midB, nMidBD);
      pushTriSmooth(wrF, nWrFD, midB, nMidBD, wrB, nWrBD);
      pushTriSmooth(midF, nMidFD, tip, nTipD, midB, nMidBD);
    }
  };

  pushWing(1);
  pushWing(-1);

  return new Float32Array(out);
}

function buildIslandMesh(rings = 38, segs = 112) {
  const verts = [];
  const sample = (rNorm, theta) => {
    const coast = islandCoastScale(theta);
    const x = Math.cos(theta) * ISLAND_RX * coast * rNorm * 1.05;
    const z = Math.sin(theta) * ISLAND_RZ * coast * rNorm * 1.05;
    const y = rNorm >= 1.0 ? -0.45 : islandHeight(x, z) - 0.05;
    const eps = 0.55;
    const hx = islandHeight(x + eps, z) - islandHeight(x - eps, z);
    const hz = islandHeight(x, z + eps) - islandHeight(x, z - eps);
    let nx = -hx / (2 * eps);
    let ny = 1.0;
    let nz = -hz / (2 * eps);
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    return [x, y, z, nx, ny, nz, rNorm];
  };
  for (let ri = 0; ri < rings; ri++) {
    const r0 = ri / rings;
    const r1 = (ri + 1) / rings;
    for (let si = 0; si < segs; si++) {
      const t0 = (si / segs) * PI * 2;
      const t1 = ((si + 1) / segs) * PI * 2;
      const a = sample(r0, t0);
      const b = sample(r1, t0);
      const c = sample(r1, t1);
      const d = sample(r0, t1);
      verts.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  }
  return new Float32Array(verts);
}

function buildReedInstances(count = 780) {
  let s = 0x51a7eed1;
  const rng = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const data = [];
  const pushReed = (x, y, z, h, lean, phase, w, yaw) => {
    data.push(x, y, z, h, lean, phase, w, yaw);
  };

  // Organic tufts tracing the irregular multi-lobed island shoreline
  const clusterCount = 32;
  const clusterCenters = [];
  for (let c = 0; c < clusterCount; c++) {
    clusterCenters.push((c / clusterCount) * PI * 2 + (rng() - 0.5) * 0.22);
  }
  const clusteredCount = Math.floor(count * 0.80);
  for (let i = 0; i < clusteredCount; i++) {
    const center = clusterCenters[i % clusterCount];
    const theta = center + (rng() - 0.5) * 0.18;
    const coast = islandCoastScale(theta);
    const radFrac = 0.84 + rng() * 0.19;
    const x = Math.cos(theta) * ISLAND_RX * coast * radFrac + (rng() - 0.5) * 0.65;
    const z = Math.sin(theta) * ISLAND_RZ * coast * radFrac + (rng() - 0.5) * 0.50;
    const y = Math.max(-0.12, islandHeight(x, z) - 0.08);
    const h = 0.72 + rng() * 1.65;
    const lean = 0.16 + rng() * 0.52;
    const phase = rng() * PI * 2;
    const w = 0.028 + rng() * 0.024;
    const yaw = theta + (rng() - 0.5) * 1.6;
    pushReed(x, y, z, h, lean, phase, w, yaw);
  }
  const sparseCount = count - clusteredCount;
  for (let i = 0; i < sparseCount; i++) {
    const theta = rng() * PI * 2;
    const coast = islandCoastScale(theta);
    const radFrac = 0.78 + rng() * 0.24;
    const x = Math.cos(theta) * ISLAND_RX * coast * radFrac;
    const z = Math.sin(theta) * ISLAND_RZ * coast * radFrac;
    const y = Math.max(-0.10, islandHeight(x, z) - 0.06);
    const h = 0.55 + rng() * 1.25;
    const lean = 0.12 + rng() * 0.42;
    const phase = rng() * PI * 2;
    const w = 0.024 + rng() * 0.018;
    const yaw = theta + (rng() - 0.5) * 2.0;
    pushReed(x, y, z, h, lean, phase, w, yaw);
  }

  // Right/east offshore marsh clumps giving depth near the fishing boat
  const marshCount = 120;
  const marshCenters = [
    [36.0, 17.5],
    [41.5, 19.2],
    [-40.0, 14.0],
  ];
  for (let i = 0; i < marshCount; i++) {
    const [cx, cz] = marshCenters[i % marshCenters.length];
    const ang = rng() * PI * 2;
    const rad = Math.pow(rng(), 0.65) * 3.4;
    const x = cx + Math.cos(ang) * rad;
    const z = cz + Math.sin(ang) * rad * 0.75;
    const y = -0.10;
    const h = 0.8 + rng() * 1.7;
    const lean = 0.18 + rng() * 0.56;
    const phase = rng() * PI * 2;
    const w = 0.028 + rng() * 0.022;
    const yaw = ang + (rng() - 0.5) * 1.4;
    pushReed(x, y, z, h, lean, phase, w, yaw);
  }
  return { floats: new Float32Array(data), count: count + marshCount };
}

// Procedural 3D wooden rowboat + seated old man fishing + animated rod, taut line, bobber & lantern
// Vertex format: [x, y, z, nx, ny, nz, matId]
// matId:
//   0.0        = dark weathered wood (hull, thwarts, oar, lantern crook)
//   1.0        = lower old man (legs/seat)
//   1.5        = upper old man (tilts with armPose)
//   2.0..2.90  = fishing rod (flex = matId - 2.0)
//   3.0        = glowing oil lantern
//   4.0        = dynamic bobber (positioned at world fisherB.xy / fisherA.y)
//   5.0 / 5.5  = taut fishing line (5.0 = rod tip, 5.5 = bobber top)
function buildFishermanBoatMesh() {
  const out = [];
  const pushTri = (a, b, c, mat) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (const p of [a, b, c]) {
      out.push(p[0], p[1], p[2], nx, ny, nz, mat);
    }
  };
  const pushQuad = (a, b, c, d, mat) => {
    pushTri(a, b, c, mat);
    pushTri(a, c, d, mat);
  };
  const pushBox = (cx, cy, cz, hx, hy, hz, mat) => {
    const p = [
      [cx - hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz - hz],
      [cx + hx, cy + hy, cz - hz], [cx - hx, cy + hy, cz - hz],
      [cx - hx, cy - hy, cz + hz], [cx + hx, cy - hy, cz + hz],
      [cx + hx, cy + hy, cz + hz], [cx - hx, cy + hy, cz + hz],
    ];
    pushQuad(p[0], p[1], p[2], p[3], mat);
    pushQuad(p[5], p[4], p[7], p[6], mat);
    pushQuad(p[4], p[0], p[3], p[7], mat);
    pushQuad(p[1], p[5], p[6], p[2], mat);
    pushQuad(p[3], p[2], p[6], p[7], mat);
    pushQuad(p[4], p[5], p[1], p[0], mat);
  };
  const pushTube = (p0, r0, p1, r1, segs, mat) => {
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
    const len = Math.hypot(ax, ay, az) || 1;
    const dx = ax / len, dy = ay / len, dz = az / len;
    const rx = Math.abs(dy) > 0.9 ? 1 : 0, ry = Math.abs(dy) > 0.9 ? 0 : 1;
    let ux = dy * 0 - dz * ry, uy = dz * rx - dx * 0, uz = dx * ry - dy * rx;
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    const vx = dy * uz - dz * uy, vy = dz * ux - dx * uz, vz = dx * uy - dy * ux;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * PI * 2;
      const a1 = ((i + 1) / segs) * PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const q0 = [p0[0] + (ux * c0 + vx * s0) * r0, p0[1] + (uy * c0 + vy * s0) * r0, p0[2] + (uz * c0 + vz * s0) * r0];
      const q1 = [p0[0] + (ux * c1 + vx * s1) * r0, p0[1] + (uy * c1 + vy * s1) * r0, p0[2] + (uz * c1 + vz * s1) * r0];
      const q2 = [p1[0] + (ux * c1 + vx * s1) * r1, p1[1] + (uy * c1 + vy * s1) * r1, p1[2] + (uz * c1 + vz * s1) * r1];
      const q3 = [p1[0] + (ux * c0 + vx * s0) * r1, p1[1] + (uy * c0 + vy * s0) * r1, p1[2] + (uz * c0 + vz * s0) * r1];
      pushQuad(q0, q1, q2, q3, mat);
    }
  };
  const pushDisc = (cx, cy, cz, r, segs, mat, tiltX = 0) => {
    const center = [cx, cy, cz];
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * PI * 2;
      const a1 = ((i + 1) / segs) * PI * 2;
      const p0 = [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r * Math.sin(tiltX), cz + Math.sin(a0) * r * Math.cos(tiltX)];
      const p1 = [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r * Math.sin(tiltX), cz + Math.sin(a1) * r * Math.cos(tiltX)];
      pushTri(center, p0, p1, mat);
      pushTri(center, p1, p0, mat);
    }
  };

  // 1. Curved wooden skiff hull along Z (-2.15 stern .. +2.15 bow)
  const stations = 12;
  const profiles = [];
  for (let i = 0; i <= stations; i++) {
    const u = i / stations; // 0 = stern, 1 = bow
    const z = -2.15 + u * 4.30;
    const beam = Math.sin(u * PI) * 0.78;
    const bowLift = Math.pow(Math.max(0, Math.abs(u - 0.5) * 2.0), 2.1) * 0.28;
    const gunY = 0.44 + bowLift;
    const chineW = beam * 0.68;
    const keelY = -0.14 + Math.pow(Math.abs(u - 0.5) * 2.0, 2.4) * 0.14;
    profiles.push([
      [-beam, gunY, z],
      [-chineW, 0.08 + bowLift * 0.45, z],
      [0, keelY, z],
      [chineW, 0.08 + bowLift * 0.45, z],
      [beam, gunY, z],
    ]);
  }
  for (let i = 0; i < stations; i++) {
    const a = profiles[i], b = profiles[i + 1];
    for (let k = 0; k < 4; k++) {
      pushQuad(a[k], b[k], b[k + 1], a[k + 1], 0);
      pushQuad(a[k], a[k + 1], b[k + 1], b[k], 0);
    }
  }
  // Wooden interior thwarts (benches) + resting oar
  pushBox(0, 0.34, -0.55, 0.66, 0.035, 0.20, 0);
  pushBox(0, 0.36, 0.85, 0.56, 0.035, 0.18, 0);
  pushTube([-0.42, 0.46, -1.25], 0.025, [-0.52, 0.48, 0.88], 0.022, 6, 0);

  // 2. Seated old man silhouette fishing toward +Z (bow)
  // Legs / boots resting inside hull (mat 1.0 = static seated lower body)
  pushTube([-0.14, 0.42, -0.45], 0.095, [-0.16, 0.40, 0.18], 0.085, 7, 1.0);
  pushTube([0.14, 0.42, -0.45], 0.095, [0.16, 0.40, 0.18], 0.085, 7, 1.0);
  // Hunched coat torso (mat 1.5 = animates subtly with armPose)
  pushTube([0.0, 0.38, -0.55], 0.25, [0.0, 1.04, -0.34], 0.23, 8, 1.5);
  pushBox(0.0, 1.05, -0.34, 0.26, 0.09, 0.16, 1.5);
  // Arms reaching forward holding the fishing rod butt
  pushTube([-0.24, 1.02, -0.32], 0.075, [-0.04, 0.90, 0.26], 0.06, 6, 1.5);
  pushTube([0.24, 1.02, -0.32], 0.075, [0.04, 0.95, 0.38], 0.06, 6, 1.5);
  // Neck & head
  pushTube([0.0, 1.12, -0.30], 0.085, [0.0, 1.24, -0.26], 0.085, 7, 1.5);
  pushTube([0.0, 1.24, -0.25], 0.135, [0.0, 1.46, -0.21], 0.115, 8, 1.5);
  // Wide-brimmed slouch fisherman's hat
  pushDisc(0.0, 1.42, -0.20, 0.34, 12, 1.5, 0.14);
  pushTube([0.0, 1.42, -0.21], 0.145, [0.0, 1.62, -0.24], 0.11, 8, 1.5);

  // 3. Gracefully arching fishing rod (8 curved segments with flex encoded in matId 2.0..2.9)
  const rodPts = [
    [0.0, 0.88, 0.16],
    [0.0, 1.08, 0.72],
    [0.0, 1.38, 1.32],
    [0.0, 1.70, 1.92],
    [0.0, 1.96, 2.52],
    [0.0, 2.08, 3.12],
    [0.0, 2.02, 3.68],
    [0.0, 1.82, 4.10],
    [0.0, 1.56, 4.35],
  ];
  for (let i = 0; i < rodPts.length - 1; i++) {
    const r0 = 0.026 * (1 - i * 0.095);
    const r1 = 0.026 * (1 - (i + 1) * 0.095);
    const flex0 = (i / (rodPts.length - 1)) * 0.90;
    const flex1 = ((i + 1) / (rodPts.length - 1)) * 0.90;
    const p0 = rodPts[i], p1 = rodPts[i + 1];
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
    const len = Math.hypot(ax, ay, az) || 1;
    const dx = ax / len, dy = ay / len, dz = az / len;
    const rx = Math.abs(dy) > 0.9 ? 1 : 0, ry = Math.abs(dy) > 0.9 ? 0 : 1;
    let ux = -dz * ry, uy = dz * rx, uz = dx * ry - dy * rx;
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    const vx = dy * uz - dz * uy, vy = dz * ux - dx * uz, vz = dx * uy - dy * ux;
    const segs = 5;
    for (let s = 0; s < segs; s++) {
      const a0 = (s / segs) * PI * 2;
      const a1 = ((s + 1) / segs) * PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const q0 = [p0[0] + (ux * c0 + vx * s0) * r0, p0[1] + (uy * c0 + vy * s0) * r0, p0[2] + (uz * c0 + vz * s0) * r0];
      const q1 = [p0[0] + (ux * c1 + vx * s1) * r0, p0[1] + (uy * c1 + vy * s1) * r0, p0[2] + (uz * c1 + vz * s1) * r0];
      const q2 = [p1[0] + (ux * c1 + vx * s1) * r1, p1[1] + (uy * c1 + vy * s1) * r1, p1[2] + (uz * c1 + vz * s1) * r1];
      const q3 = [p1[0] + (ux * c0 + vx * s0) * r1, p1[1] + (uy * c0 + vy * s0) * r1, p1[2] + (uz * c0 + vz * s0) * r1];
      const n0 = [ux * c0 + vx * s0, uy * c0 + vy * s0, uz * c0 + vz * s0];
      const n1 = [ux * c1 + vx * s1, uy * c1 + vy * s1, uz * c1 + vz * s1];
      out.push(q0[0], q0[1], q0[2], n0[0], n0[1], n0[2], 2.0 + flex0);
      out.push(q1[0], q1[1], q1[2], n1[0], n1[1], n1[2], 2.0 + flex0);
      out.push(q2[0], q2[1], q2[2], n1[0], n1[1], n1[2], 2.0 + flex1);
      out.push(q0[0], q0[1], q0[2], n0[0], n0[1], n0[2], 2.0 + flex0);
      out.push(q2[0], q2[1], q2[2], n1[0], n1[1], n1[2], 2.0 + flex1);
      out.push(q3[0], q3[1], q3[2], n0[0], n0[1], n0[2], 2.0 + flex1);
    }
  }
  // Dynamic taut fishing line (mat 5.0 = rod tip endpoint, 5.5 = bobber endpoint)
  const lineR = 0.008;
  for (let s = 0; s < 4; s++) {
    const a0 = (s / 4) * PI * 2;
    const a1 = ((s + 1) / 4) * PI * 2;
    const x0 = Math.cos(a0) * lineR, z0 = Math.sin(a0) * lineR;
    const x1 = Math.cos(a1) * lineR, z1 = Math.sin(a1) * lineR;
    out.push(x0, 1.56, 4.35 + z0, Math.cos(a0), 0, Math.sin(a0), 5.0);
    out.push(x1, 1.56, 4.35 + z1, Math.cos(a1), 0, Math.sin(a1), 5.0);
    out.push(x1, 0.0, z1, Math.cos(a1), 0, Math.sin(a1), 5.5);
    out.push(x0, 1.56, 4.35 + z0, Math.cos(a0), 0, Math.sin(a0), 5.0);
    out.push(x1, 0.0, z1, Math.cos(a1), 0, Math.sin(a1), 5.5);
    out.push(x0, 0.0, z0, Math.cos(a0), 0, Math.sin(a0), 5.5);
  }
  // Dynamic floating bobber centered at local origin (placed at world fisherB.xy / fisherA.y in shader)
  pushTube([0.0, -0.04, 0.0], 0.052, [0.0, 0.09, 0.0], 0.032, 7, 4.0);
  pushDisc(0.0, 0.09, 0.0, 0.032, 7, 4.0, 0);

  // 4. Bow lantern crook + glowing amber oil lantern
  pushTube([0.0, 0.68, 1.94], 0.022, [0.0, 1.12, 2.04], 0.018, 5, 0);
  pushTube([0.0, 1.12, 2.04], 0.018, [0.0, 1.06, 2.16], 0.016, 5, 0);
  pushTube([0.0, 0.80, 2.14], 0.095, [0.0, 0.99, 2.14], 0.095, 8, 3);
  pushDisc(0.0, 1.00, 2.14, 0.12, 8, 0, 0);

  return new Float32Array(out);
}

function buildFishMesh() {
  // Sleek ~28-triangle fish silhouette facing +Z, tail at -Z
  // Vertex format: [x, y, z, wagW, nx, ny, nz]
  const out = [];
  const pushTri = (a, b, c) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (const p of [a, b, c]) {
      out.push(p[0], p[1], p[2], p[3], nx, ny, nz);
    }
  };

  const nose = [0.0, 0.0, 0.48, 0.0];
  const mTop = [0.0, 0.14, 0.12, 0.18];
  const mBot = [0.0, -0.12, 0.12, 0.18];
  const mL   = [-0.08, 0.0, 0.12, 0.18];
  const mR   = [0.08, 0.0, 0.12, 0.18];

  const bTop = [0.0, 0.09, -0.18, 0.56];
  const bBot = [0.0, -0.08, -0.18, 0.56];
  const bL   = [-0.045, 0.0, -0.18, 0.56];
  const bR   = [0.045, 0.0, -0.18, 0.56];

  const ped = [0.0, 0.0, -0.34, 0.80];
  const tTop = [0.0, 0.14, -0.56, 1.0];
  const tMid = [0.0, 0.0, -0.46, 0.94];
  const tBot = [0.0, -0.13, -0.56, 1.0];

  // Nose -> midbody (4 tris)
  pushTri(nose, mR, mTop);
  pushTri(nose, mTop, mL);
  pushTri(nose, mL, mBot);
  pushTri(nose, mBot, mR);

  // Midbody -> back (8 tris)
  pushTri(mTop, mR, bR); pushTri(mTop, bR, bTop);
  pushTri(mL, mTop, bTop); pushTri(mL, bTop, bL);
  pushTri(mBot, mL, bL); pushTri(mBot, bL, bBot);
  pushTri(mR, mBot, bBot); pushTri(mR, bBot, bR);

  // Back -> peduncle (4 tris)
  pushTri(bTop, bR, ped);
  pushTri(bL, bTop, ped);
  pushTri(bBot, bL, ped);
  pushTri(bR, bBot, ped);

  // Forked tail fin (double-sided, 4 tris)
  pushTri(ped, tTop, tMid);
  pushTri(ped, tMid, tBot);
  pushTri(ped, tMid, tTop);
  pushTri(ped, tBot, tMid);

  // Dorsal fin (double-sided, 2 tris)
  const dF = [0.0, 0.12, 0.14, 0.18];
  const dP = [0.0, 0.23, -0.02, 0.36];
  const dB = [0.0, 0.09, -0.14, 0.50];
  pushTri(dF, dP, dB);
  pushTri(dF, dB, dP);

  // Pectoral side fins (double-sided, 4 tris)
  const pLR = [-0.075, -0.02, 0.10, 0.20];
  const pLT = [-0.18, -0.06, -0.06, 0.32];
  const pLB = [-0.065, -0.04, -0.02, 0.28];
  pushTri(pLR, pLT, pLB);
  pushTri(pLR, pLB, pLT);
  const pRR = [0.075, -0.02, 0.10, 0.20];
  const pRT = [0.18, -0.06, -0.06, 0.32];
  const pRB = [0.065, -0.04, -0.02, 0.28];
  pushTri(pRR, pRB, pRT);
  pushTri(pRR, pRT, pRB);

  return new Float32Array(out);
}

function buildWaterPlaneMesh() {
  const S = 520;
  return new Float32Array([
    -S, 0, -S,
     S, 0, -S,
     S, 0,  S,
    -S, 0, -S,
     S, 0,  S,
    -S, 0,  S,
  ]);
}

// ── WGSL Shaders ─────────────────────────────────────────────────────────────

const COMMON_UNIFORMS_WGSL = /* wgsl */ `
struct FrameUniforms {
  viewProj : mat4x4<f32>,
  invViewProj : mat4x4<f32>,
  camTime : vec4<f32>,     // xyz = cameraPos, w = time
  sunHawk : vec4<f32>,     // xyz = sunDir, w = hawkActive
  viewport : vec4<f32>,    // x = w, y = h, z = fogDensity, w = followBirdIdx
  fisherA : vec4<f32>,     // x = rodBend, y = bobberY, z = armPose, w = splashPulse
  fisherB : vec4<f32>,     // x = bobberX, y = bobberZ, z = splashX, w = splashZ
  flightFx : vec4<f32>,    // x = speedFx, y = diveFx, z = windX, w = windZ
  flightVel : vec4<f32>,   // xyz = relative airflow velocity, w = streakAlpha
}

@group(0) @binding(0) var<uniform> u : FrameUniforms;

fn hash11(p_in : f32) -> f32 {
  var p = fract(p_in * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

fn hash21(p_in : vec2<f32>) -> f32 {
  var p = fract(p_in * vec2<f32>(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

fn rot2(p : vec2<f32>) -> vec2<f32> {
  return vec2<f32>(0.80 * p.x - 0.60 * p.y, 0.60 * p.x + 0.80 * p.y);
}

fn noise2(p : vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let s = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2<f32>(1.0, 0.0));
  let c = hash21(i + vec2<f32>(0.0, 1.0));
  let d = hash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}

fn fbm(p_in : vec2<f32>) -> f32 {
  var v = 0.0;
  var a = 0.5;
  var p = p_in;
  for (var i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = rot2(p) * 2.05 + vec2<f32>(17.1, 31.7);
    a *= 0.5;
  }
  return v;
}

fn fbm5(p_in : vec2<f32>) -> f32 {
  var v = 0.0;
  var a = 0.5;
  var p = p_in;
  for (var i = 0; i < 5; i++) {
    v += a * noise2(p);
    p = rot2(p) * 2.07 + vec2<f32>(19.3, 37.1);
    a *= 0.5;
  }
  return v;
}

// ACES filmic tone mapping (Narkowicz fit) in linear HDR space
fn aces_tonemap(col : vec3<f32>) -> vec3<f32> {
  let x = max(col, vec3<f32>(0.0));
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn to_display(linearCol : vec3<f32>) -> vec3<f32> {
  let mapped = aces_tonemap(linearCol * 1.18);
  return pow(max(mapped, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
}

// Sharp high-frequency spruce/pine skyline with neighbor overlap & branch jaggedness
fn conifer_height(az : f32, freq : f32, seed : f32, baseH : f32, ampH : f32) -> f32 {
  let warped = az + 0.008 * sin(az * 7.3 + seed) + 0.004 * (noise2(vec2<f32>(az * 19.0, seed)) - 0.5);
  let x = warped * freq;
  let cell = floor(x);
  var hMax = baseH;
  for (var ox = -1; ox <= 1; ox++) {
    let id = cell + f32(ox);
    let r1 = hash11(id * 1.17 + seed * 13.7);
    let r2 = hash11(id * 2.93 + seed * 7.3);
    let r3 = hash11(id * 5.41 + seed * 3.1);
    let center = id + 0.18 + 0.64 * r1;
    let halfW = 0.42 + 0.58 * r2;
    let d = abs(x - center) / halfW;
    if (d < 1.0) {
      // Triangular pine spire with subtle drooping bough notches along the sides
      let notch = 0.84 + 0.16 * abs(fract((1.0 - d) * (3.5 + 2.5 * r3)) * 2.0 - 1.0);
      let spire = pow(max(0.0, 1.0 - d), 1.32) * notch;
      let treeH = baseH + ampH * (0.30 + 0.92 * r3 * r3) * spire;
      hMax = max(hMax, treeH);
    }
  }
  return hMax;
}

// Linear-HDR twilight sky dome (tone-mapped by caller via to_display)
fn twilight_sky_linear(dir : vec3<f32>, time : f32, include_horizon_features : bool) -> vec3<f32> {
  let elev = clamp(dir.y, -0.05, 1.0);
  let az = atan2(dir.x, -dir.z);

  // Calibrated linear-space dusk palette: warm apricot-peach horizon -> dusty rose -> mauve-violet zenith
  let colHorizon = vec3<f32>(0.96, 0.46, 0.24);
  let colPeach   = vec3<f32>(0.72, 0.28, 0.23);
  let colRose    = vec3<f32>(0.34, 0.15, 0.22);
  let colZenith  = vec3<f32>(0.095, 0.062, 0.125);

  var col = mix(colHorizon, colPeach, smoothstep(0.0, 0.16, elev));
  col = mix(col, colRose, smoothstep(0.11, 0.36, elev));
  col = mix(col, colZenith, smoothstep(0.28, 0.86, elev));

  // Warm atmospheric horizon glow behind the 4 island trees (right-center sun azimuth)
  let sunDir = normalize(u.sunHawk.xyz);
  let sunDot = max(0.0, dot(dir, sunDir));
  let elevN = elev / 0.24;
  let horizFocus = exp(-(elevN * elevN));
  col += vec3<f32>(1.15, 0.50, 0.18) * pow(sunDot, 3.6) * horizFocus * 0.62;
  col += vec3<f32>(1.55, 0.82, 0.36) * pow(sunDot, 18.0) * (0.45 + 0.55 * horizFocus) * 0.42;

  // Painterly diagonal dusk cloud streaks (5-octave domain-warped FBM with bottom-lit shading)
  if (elev > 0.008) {
    let cuv = dir.xz / (elev + 0.20);
    let flow = vec2<f32>(time * 0.007, -time * 0.0028);
    // Diagonal shear aligned across the dusk sky
    let diag = vec2<f32>(cuv.x * 0.62 + cuv.y * 0.34, cuv.y * 1.48 - cuv.x * 0.28) + flow;
    let warp = vec2<f32>(
      fbm(diag * 0.45 + vec2<f32>(1.7, 9.2)),
      fbm(diag * 0.45 + vec2<f32>(8.3, 2.8)),
    );
    let p = diag + (warp - vec2<f32>(0.5)) * 0.95;
    let cBase = fbm5(p);
    let cDetail = fbm5(vec2<f32>(p.x * 2.15 + 4.2, p.y * 2.65 - 1.9) - flow * 0.6);
    let density = cBase * 0.68 + cDetail * 0.32;
    let cloudMask = smoothstep(0.45, 0.80, density)
                  * smoothstep(0.015, 0.14, elev)
                  * (1.0 - smoothstep(0.58, 0.94, elev));

    // Directional sample toward sun for warm glowing cloud undersides vs dusty-lavender tops
    let sOff = vec2<f32>(0.09, -0.14);
    let cSun = fbm5(p + sOff) * 0.68 + fbm5(vec2<f32>((p.x + sOff.x) * 2.15 + 4.2, (p.y + sOff.y) * 2.65 - 1.9) - flow * 0.6) * 0.32;
    let litEdge = clamp((density - cSun) * 4.5 + 0.52, 0.0, 1.0);
    let sunWarmth = clamp(pow(sunDot, 1.4) * 0.72 + (1.0 - elev) * 0.55, 0.0, 1.0);

    let cloudTopCol = mix(vec3<f32>(0.15, 0.088, 0.145), vec3<f32>(0.29, 0.145, 0.205), sunWarmth);
    let cloudBotCol = mix(vec3<f32>(0.76, 0.34, 0.24), vec3<f32>(1.45, 0.68, 0.36), sunWarmth);
    let cloudCol = mix(cloudTopCol, cloudBotCol, smoothstep(0.18, 0.88, litEdge * (0.65 + 0.35 * sunWarmth)));

    col = mix(col, cloudCol, cloudMask * 0.68);
  }

  if (include_horizon_features) {
    // Distant misty rolling ridge 1 (exponential atmospheric perspective)
    let r1 = 0.026 + 0.032 * (0.5 + 0.5 * sin(az * 2.3 + 0.8)) * (0.55 + 0.45 * cos(az * 1.15 - 0.35))
           + 0.022 * fbm(vec2<f32>(az * 4.1, 2.3));
    if (elev < r1) {
      let haze1 = exp(-0.55);
      let ridge1Col = mix(vec3<f32>(0.54, 0.28, 0.24), vec3<f32>(0.26, 0.14, 0.17), smoothstep(0.0, r1, elev));
      let m1Blend = mix(col, ridge1Col, haze1 * 0.78);
      col = mix(col, m1Blend, smoothstep(0.0, 0.004, r1 - elev));
    }

    // Closer misty rolling ridge 2
    let r2 = 0.017 + 0.018 * (0.5 + 0.5 * sin(az * 3.7 - 1.2))
           + 0.015 * fbm(vec2<f32>(az * 7.8 + 1.9, 5.4));
    if (elev < r2) {
      let ridge2Col = mix(vec3<f32>(0.34, 0.16, 0.16), vec3<f32>(0.16, 0.088, 0.105), smoothstep(0.0, r2, elev));
      col = mix(col, ridge2Col, smoothstep(0.0, 0.003, r2 - elev) * 0.84);
    }

    // Far hazy high-frequency spruce/pine treeline
    let pineFar = conifer_height(az, 175.0, 1.7, 0.006, 0.019);
    if (elev < pineFar && elev >= -0.002) {
      let farEdge = smoothstep(0.0, 0.0018, pineFar - elev);
      let farCol = mix(vec3<f32>(0.115, 0.062, 0.072), vec3<f32>(0.26, 0.125, 0.105), pow(sunDot, 3.0) * 0.55);
      col = mix(col, farCol, farEdge * 0.82);
    }

    // Closer crisp dark pine treeline silhouette across the far lake bank
    let pineNear = conifer_height(az, 128.0, 4.9, 0.0035, 0.0165);
    if (elev < pineNear && elev >= -0.002) {
      let nearEdge = smoothstep(0.0, 0.0014, pineNear - elev);
      let nearCol = mix(vec3<f32>(0.026, 0.014, 0.018), vec3<f32>(0.085, 0.038, 0.032), pow(sunDot, 4.0) * 0.42);
      col = mix(col, nearCol, nearEdge * 0.94);
    }

    // Soft luminous low lake mist softening the far bank seam
    let mistN = abs(elev - 0.003) / 0.021;
    let mistBand = exp(-(mistN * mistN));
    let mistCol = mix(vec3<f32>(0.76, 0.40, 0.25), vec3<f32>(1.05, 0.58, 0.32), pow(sunDot, 2.6) * 0.65);
    col = mix(col, mistCol, mistBand * 0.42);
  }

  return col;
}
`;

const SKY_WGSL = COMMON_UNIFORMS_WGSL + /* wgsl */ `
struct SkyOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) ndc : vec2<f32>,
}

@vertex fn vs_sky(@builtin(vertex_index) vid : u32) -> SkyOut {
  var pts = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  var out : SkyOut;
  out.pos = vec4<f32>(pts[vid], 0.9999, 1.0);
  out.ndc = pts[vid];
  return out;
}

@fragment fn fs_sky(in : SkyOut) -> @location(0) vec4<f32> {
  let farH = u.invViewProj * vec4<f32>(in.ndc, 1.0, 1.0);
  let farW = farH.xyz / max(abs(farH.w), 1e-5);
  let dir = normalize(farW - u.camTime.xyz);
  let lin = twilight_sky_linear(dir, u.camTime.w, true);
  return vec4<f32>(to_display(lin), 1.0);
}
`;

const WATER_WGSL = COMMON_UNIFORMS_WGSL + /* wgsl */ `
struct WaterOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
}

@vertex fn vs_water(@location(0) p : vec3<f32>) -> WaterOut {
  var out : WaterOut;
  out.worldPos = p;
  out.pos = u.viewProj * vec4<f32>(p, 1.0);
  return out;
}

// 4-direction organic capillary wave height gradient (no parallel stripes)
fn water_normal(wp : vec2<f32>, t : f32, dist : f32) -> vec3<f32> {
  // Smooth distance attenuation keeps near water gently rippled and far lake glassy
  let atten = 1.0 / (1.0 + dist * 0.028 + dist * dist * 0.00028);

  let d0 = vec2<f32>(0.84, 0.54);
  let d1 = vec2<f32>(-0.46, 0.89);
  let d2 = vec2<f32>(0.29, -0.96);
  let d3 = vec2<f32>(-0.91, -0.41);

  let p0 = dot(wp, d0) * 1.18 + t * 0.62;
  let p1 = dot(wp, d1) * 1.73 - t * 0.78;
  let p2 = dot(wp, d2) * 2.91 + t * 1.05;
  let p3 = dot(wp, d3) * 4.37 - t * 1.32;

  var grad = d0 * (cos(p0) * 0.011)
           + d1 * (cos(p1) * 0.0085)
           + d2 * (cos(p2) * 0.0055)
           + d3 * (cos(p3) * 0.0038);

  // Organic FBM micro-capillary perturbation via finite differences
  let eps = 0.22;
  let baseUV = rot2(wp * 0.34) + vec2<f32>(t * 0.06, -t * 0.09);
  let hC = fbm(baseUV);
  let hX = fbm(baseUV + vec2<f32>(eps, 0.0));
  let hZ = fbm(baseUV + vec2<f32>(0.0, eps));
  grad += vec2<f32>(hX - hC, hZ - hC) * (0.042 / eps) * 0.16;

  // Fine wind-catspaw shimmer variation across lake
  let gust = 0.55 + 0.45 * noise2(wp * 0.09 + vec2<f32>(t * 0.04, -t * 0.025));
  grad *= atten * gust;

  return normalize(vec3<f32>(-grad.x, 1.0, -grad.y));
}

@fragment fn fs_water(in : WaterOut) -> @location(0) vec4<f32> {
  let t = u.camTime.w;
  let camPos = u.camTime.xyz;
  let toFrag = in.worldPos - camPos;
  let dist = length(toFrag);
  let viewDir = toFrag / max(dist, 1e-4);
  let wp = in.worldPos.xz;

  let normal = water_normal(wp, t, dist);
  let reflDir = reflect(viewDir, normal);
  let safeRefl = normalize(vec3<f32>(reflDir.x, max(0.002, abs(reflDir.y)), reflDir.z));
  var col = twilight_sky_linear(safeRefl, t, true);

  // Warm peach-gold twilight sun glitter path across organic ripples
  let sunDir = normalize(u.sunHawk.xyz);
  let halfVec = normalize(sunDir - viewDir);
  let ndh = max(0.0, dot(normal, halfVec));
  let specBroad = pow(ndh, 48.0) * 0.38;
  let specCrisp = pow(ndh, 320.0) * 1.45;
  col += vec3<f32>(1.45, 0.78, 0.38) * (specBroad + specCrisp) * smoothstep(8.0, 26.0, dist);

  // Soft dark shoreline AO + subtle wet rim shadowing tracing the exact irregular coastline
  let ix = wp.x / 48.0;
  let iz = wp.y / 22.0;
  let itheta = atan2(iz, ix);
  let icoast = 1.0
    + 0.16 * sin(itheta * 2.0 + 0.55)
    + 0.12 * cos(itheta * 3.0 - 0.85)
    - 0.08 * sin(itheta * 4.0 + 1.4)
    + 0.055 * cos(itheta * 5.0 + 0.3)
    + 0.035 * sin(itheta * 7.0 - 1.1);
  let ir = sqrt(ix * ix + iz * iz) / max(icoast, 0.4);
  let shoreAO = smoothstep(0.95, 1.32, ir);
  let wetRim = smoothstep(0.98, 1.08, ir);
  col *= mix(0.26, 0.94, shoreAO) * mix(0.62, 1.0, wetRim);

  // Dynamic concentric ripple rings expanding from the live fishing bobber
  let bobD = length(wp - u.fisherB.xy);
  let dipBoost = 1.0 + clamp(-u.fisherA.y * 5.0, 0.0, 1.8);
  let bobInWater = smoothstep(0.45, 0.05, abs(u.fisherA.y));
  let bobRing = sin(bobD * 7.4 - t * 3.8) * exp(-bobD * 0.56) * smoothstep(0.04, 0.36, bobD) * bobInWater * dipBoost;
  col += vec3<f32>(0.58, 0.40, 0.30) * max(0.0, bobRing) * 0.28;

  // Expanding splash ring on bread plop, bobber cast, bite & reeling breach
  let spPulse = u.fisherA.w;
  if (spPulse > 0.01) {
    let spD = length(wp - u.fisherB.zw);
    let ringR = (1.0 - spPulse) * 2.8 + 0.18;
    let ring = exp(-pow((spD - ringR) * 3.2, 2.0)) * spPulse;
    let ring2 = exp(-pow((spD - ringR * 0.55) * 4.0, 2.0)) * spPulse * 0.65;
    col += vec3<f32>(1.15, 0.78, 0.56) * (ring + ring2) * 0.65;
  }

  // Warm oil-lantern reflection shimmer from the boat's bow lantern
  let lanD = length(wp - vec2<f32>(${LANTERN_WORLD[0].toFixed(2)}, ${LANTERN_WORLD[1].toFixed(2)}));
  let lanFlick = 0.86 + 0.14 * sin(t * 7.3) * sin(t * 11.7 + 0.9);
  let lanGlow = exp(-lanD * 0.42) * lanFlick;
  col += vec3<f32>(1.65, 0.82, 0.26) * lanGlow * (0.28 + 0.38 * max(0.0, normal.z * 14.0 + 0.4));

  // Subtle deep lake body tint mixed via Schlick Fresnel
  let ndv = clamp(dot(normal, -viewDir), 0.0, 1.0);
  let schlick = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  let fresnel = clamp(mix(0.24, 0.95, schlick), 0.24, 0.96);
  let deepTint = vec3<f32>(0.032, 0.026, 0.042);
  col = mix(deepTint, col, mix(0.68, 1.0, fresnel));

  // Atmospheric horizon lake mist blending seamlessly into the sky
  let fog = smoothstep(42.0, 245.0, dist);
  let sunDot = max(0.0, dot(normalize(vec3<f32>(viewDir.x, 0.01, viewDir.z)), sunDir));
  let fogCol = mix(vec3<f32>(0.74, 0.39, 0.26), vec3<f32>(1.05, 0.56, 0.30), pow(sunDot, 2.5) * 0.65);
  col = mix(col, fogCol, fog * 0.88);

  // Keep water gently translucent over softened mirrored trees & birds near the island
  let alpha = clamp(mix(0.46, 0.94, fresnel) + fog * 0.50, 0.44, 0.97);
  return vec4<f32>(to_display(col), alpha);
}
`;

const ISLAND_WGSL = COMMON_UNIFORMS_WGSL + /* wgsl */ `
struct IslandOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
  @location(1) normal : vec3<f32>,
  @location(2) edge : f32,
}

@vertex fn vs_island(
  @location(0) p : vec3<f32>,
  @location(1) n : vec3<f32>,
  @location(2) edge : f32,
) -> IslandOut {
  var out : IslandOut;
  out.worldPos = p;
  out.normal = n;
  out.edge = edge;
  out.pos = u.viewProj * vec4<f32>(p, 1.0);
  return out;
}

@fragment fn fs_island(in : IslandOut) -> @location(0) vec4<f32> {
  let wp = in.worldPos;
  let dist = length(wp - u.camTime.xyz);
  let viewDir = normalize(u.camTime.xyz - wp);
  let sunDir = normalize(u.sunHawk.xyz);

  // Multi-scale earthy/grassy FBM texture across undulating knolls
  let macroTex = fbm(wp.xz * 0.16);
  let microTex = fbm5(rot2(wp.xz * 0.95) + vec2<f32>(4.2, -3.1));
  let tuft = macroTex * 0.55 + microTex * 0.45;

  let nrm = normalize(in.normal + vec3<f32>((microTex - 0.5) * 0.18, 0.0, (macroTex - 0.5) * 0.18));

  let darkSoil = vec3<f32>(0.011, 0.007, 0.006);
  let mossTurf = vec3<f32>(0.030, 0.020, 0.013);
  let dryGrass = vec3<f32>(0.072, 0.038, 0.022);
  let slopeLight = max(0.0, dot(nrm, sunDir) * 0.58 + 0.42);
  var col = mix(darkSoil, mossTurf, smoothstep(0.22, 0.72, tuft) * (0.45 + 0.55 * slopeLight));

  // Warm dusk horizon rim bounce along knoll crests and sunlit banks
  let crest = smoothstep(0.55, 2.35, wp.y);
  let rim = pow(max(0.0, 1.0 - clamp(dot(nrm, viewDir), 0.0, 1.0)), 2.2);
  col = mix(col, dryGrass, crest * (0.28 + 0.48 * microTex) * slopeLight);
  col += vec3<f32>(0.42, 0.18, 0.09) * rim * (0.25 + crest * 0.75) * 0.24;

  // Damp dark waterline band right at irregular shore edge
  let wet = smoothstep(0.02, 0.42, wp.y);
  col *= mix(0.40, 1.0, wet);

  let fog = smoothstep(32.0, 200.0, dist);
  col = mix(col, vec3<f32>(0.56, 0.30, 0.22), fog * 0.58);
  return vec4<f32>(to_display(col), 1.0);
}
`;

const REED_WGSL = COMMON_UNIFORMS_WGSL + /* wgsl */ `
struct ReedOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) heightT : f32,
  @location(1) dist : f32,
}

fn reed_spine(s : f32, h : f32, lean : f32, phase : f32, worldX : f32, t : f32) -> vec3<f32> {
  // Progressive breeze sway + natural outward arch along curved stalk
  let sway = sin(t * 1.42 + phase + worldX * 0.32 + s * 1.15) * 0.20
           + sin(t * 2.55 + phase * 1.73 - s * 0.6) * 0.055;
  let bend = s * s;
  let reach = (lean * 0.46 + sway) * h * bend;
  let drop = reach * reach * 0.22 / max(h, 0.25);
  return vec3<f32>(reach, s * h - drop, 0.0);
}

@vertex fn vs_reed(
  @builtin(vertex_index) vid : u32,
  @location(0) instA : vec4<f32>, // x, y, z, h
  @location(1) instB : vec4<f32>, // lean, phase, w, yaw
) -> ReedOut {
  // 3-segment curved tapered stalk (2 quads + 1 tip tri = 5 tris = 15 verts)
  let t = u.camTime.w;
  let h = instA.w;
  let lean = instB.x;
  let phase = instB.y;
  let wBase = instB.z;
  let dir = vec3<f32>(cos(instB.w), 0.0, sin(instB.w));
  let side = vec3<f32>(-dir.z, 0.0, dir.x);

  // Vertex lookup for segments [0.0..0.33], [0.33..0.68], [0.68..1.0]
  var segS = array<f32, 15>(
    0.00, 0.00, 0.33,   0.00, 0.33, 0.33,
    0.33, 0.33, 0.68,   0.33, 0.68, 0.68,
    0.68, 0.68, 1.00,
  );
  var segSide = array<f32, 15>(
    -1.0,  1.0,  1.0,  -1.0,  1.0, -1.0,
    -1.0,  1.0,  1.0,  -1.0,  1.0, -1.0,
    -1.0,  1.0,  0.0,
  );

  let s = segS[vid];
  let lr = segSide[vid];
  let taper = mix(1.0, 0.04, pow(s, 1.15));
  let sp = reed_spine(s, h, lean, phase, instA.x, t);
  let wp = instA.xyz + dir * sp.x + vec3<f32>(0.0, sp.y, 0.0) + side * (lr * wBase * taper);

  var out : ReedOut;
  out.pos = u.viewProj * vec4<f32>(wp, 1.0);
  out.heightT = s;
  out.dist = length(wp - u.camTime.xyz);
  return out;
}

@fragment fn fs_reed(in : ReedOut) -> @location(0) vec4<f32> {
  let fog = smoothstep(32.0, 190.0, in.dist);
  let baseCol = vec3<f32>(0.010, 0.006, 0.006);
  let tipCol  = vec3<f32>(0.058, 0.028, 0.019);
  var col = mix(baseCol, tipCol, smoothstep(0.25, 1.0, in.heightT));
  col = mix(col, vec3<f32>(0.50, 0.27, 0.21), fog * 0.54);
  return vec4<f32>(to_display(col), 1.0);
}
`;

const TREE_WGSL = COMMON_UNIFORMS_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read> treeSegs : array<vec4<f32>>;

struct TreeOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) normal : vec3<f32>,
  @location(1) worldPos : vec3<f32>,
  @location(2) radius : f32,
  @location(3) reflFade : f32,
  @location(4) segT : f32,
}

fn tree_vs_impl(ringXY : vec2<f32>, t : f32, iid : u32, mirror : f32) -> TreeOut {
  let a = treeSegs[iid * 2u];
  let b = treeSegs[iid * 2u + 1u];
  let p0 = a.xyz;
  let r0 = a.w;
  let p1 = b.xyz;
  let r1 = b.w;

  let axis = p1 - p0;
  let len = max(length(axis), 1e-4);
  let dir = axis / len;
  let refV = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(dir.y) > 0.94);
  let uAxis = normalize(cross(dir, refV));
  let vAxis = cross(dir, uAxis);

  // Extend slightly beyond 0..1 (-0.07..1.07) so fork joints weld seamlessly with zero gaps
  let tExt = mix(-0.07, 1.07, t);
  let r = mix(r0, r1, clamp(tExt, 0.0, 1.0));
  let nDir = normalize(uAxis * ringXY.x + vAxis * ringXY.y);
  let center = mix(p0, p1, tExt);
  var wp = center + nDir * r;

  // Subtle wind sway on thin outer twigs (keyed by world position so connected forks stay welded)
  let time = u.camTime.w;
  let twigW = (1.0 - smoothstep(0.015, 0.085, r)) * smoothstep(2.0, 9.5, center.y);
  if (twigW > 0.001) {
    let swayX = sin(time * 1.15 + center.x * 0.45 + center.y * 0.28) * 0.048
              + sin(time * 2.35 + center.z * 0.72) * 0.016;
    let swayZ = cos(time * 0.98 + center.z * 0.42 + center.y * 0.31) * 0.038;
    wp.x += swayX * twigW;
    wp.z += swayZ * twigW;
  }

  var reflFade = 1.0;
  if (mirror < 0.0) {
    let origY = wp.y;
    wp.y = -origY;
    // Softened multi-frequency ripple distortion on inverted-Y tree reflections
    let rip = sin(origY * 2.4 + time * 1.35 + wp.z * 0.65) * 0.14
            + sin(origY * 5.2 - time * 1.95 + wp.x * 0.85) * 0.06;
    wp.x += rip * smoothstep(0.0, 3.2, origY);
    reflFade = smoothstep(0.0, 0.45, origY) * (1.0 - smoothstep(1.2, 16.5, origY) * 0.56);
  }

  var out : TreeOut;
  out.pos = u.viewProj * vec4<f32>(wp, 1.0);
  out.normal = vec3<f32>(nDir.x, nDir.y * mirror, nDir.z);
  out.worldPos = wp;
  out.radius = r;
  out.reflFade = reflFade;
  out.segT = t;
  return out;
}

@vertex fn vs_tree(@location(0) ringXY : vec2<f32>, @location(1) t : f32, @builtin(instance_index) iid : u32) -> TreeOut {
  return tree_vs_impl(ringXY, t, iid, 1.0);
}

@vertex fn vs_tree_refl(@location(0) ringXY : vec2<f32>, @location(1) t : f32, @builtin(instance_index) iid : u32) -> TreeOut {
  return tree_vs_impl(ringXY, t, iid, -1.0);
}

@fragment fn fs_tree(in : TreeOut) -> @location(0) vec4<f32> {
  let viewDir = normalize(u.camTime.xyz - in.worldPos);
  let sunDir = normalize(u.sunHawk.xyz);
  let nrm = normalize(in.normal);
  let rim = pow(max(0.0, 1.0 - clamp(dot(nrm, viewDir), 0.0, 1.0)), 2.5);
  let back = max(0.0, dot(-viewDir, sunDir));
  let dist = length(in.worldPos - u.camTime.xyz);

  // Subtle micro-bark tonal variation
  let bark = fbm(vec2<f32>(in.worldPos.y * 2.8, in.worldPos.x * 5.2 + in.worldPos.z * 5.2));
  var col = mix(vec3<f32>(0.008, 0.0045, 0.0048), vec3<f32>(0.022, 0.011, 0.009), bark);
  col += vec3<f32>(0.58, 0.25, 0.14) * rim * (0.20 + back * 0.56) * smoothstep(0.012, 0.12, in.radius);

  let fog = smoothstep(38.0, 210.0, dist);
  col = mix(col, vec3<f32>(0.56, 0.29, 0.22), fog * 0.62);
  return vec4<f32>(to_display(col), 1.0);
}

@fragment fn fs_tree_refl(in : TreeOut) -> @location(0) vec4<f32> {
  let col = vec3<f32>(0.026, 0.014, 0.018);
  return vec4<f32>(to_display(col), clamp(in.reflFade * 0.48, 0.0, 0.52));
}
`;

const BIRD_WGSL = COMMON_UNIFORMS_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read> birds : array<vec4<f32>>;

struct BirdOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) normal : vec3<f32>,
  @location(1) worldPos : vec3<f32>,
  @location(2) tint : f32,
  @location(3) reflFade : f32,
  @location(4) isHawk : f32,
  @location(5) focusMask : f32,
}

fn bird_vertex_impl(
  lp_in : vec3<f32>,
  jointW : f32,
  wingSide : f32,
  ln_in : vec3<f32>,
  posScale : vec4<f32>,
  fwdBank : vec4<f32>,
  wingData : vec4<f32>, // phase, amp, state, tint
  mirror : f32,
  isHawk : f32,
  focusMask : f32,
) -> BirdOut {
  var lp = lp_in;
  var ln = ln_in;
  let phase = wingData.x;
  let amp = wingData.y;
  let state = wingData.z;
  let isPerched = state > 0.5 && state < 1.5;
  let isHawkEff = select(isHawk, 1.0, state >= 2.95);
  let diveTuck = select(0.0, clamp(state - 3.0, 0.0, 1.0), state >= 2.95);

  if (abs(wingSide) > 0.1) {
    if (isPerched) {
      // Clean tight wing fold neatly along the flanks when perched
      lp.x *= 0.22;
      lp.y = lp.y * 0.65 - 0.022 * jointW;
      lp.z = mix(lp.z, -0.145, jointW * 0.62);
    } else {
      // Smooth blend between gliding posture (amp < 0.30) and active asymmetric wingbeat
      let glideBlend = smoothstep(0.14, 0.34, amp);
      let flapAmp = max(0.0, amp) * glideBlend;

      // Gliding shallow dihedral V-set with minimal tip flutter
      let flutter = sin(phase * 0.85) * 0.018 * jointW;
      let glideY = abs(lp.x) * 0.14 + flutter;
      let glideZ = -0.024 * jointW;

      // Asymmetric avian wingbeat: sharper powerful downstroke, slightly tucked upstroke recovery
      let beat = sin(phase) + 0.24 * sin(phase * 2.0 - 0.35);
      // Outer primary feather flex lag
      let tipLag = sin(phase - 0.65) + 0.18 * sin((phase - 0.65) * 2.0 - 0.35);
      let ang = mix(beat * 0.68, tipLag * 0.88, jointW) * flapAmp;

      let upstroke = smoothstep(-0.15, 0.85, beat);
      let wristTuck = upstroke * 0.24 * jointW * flapAmp;

      // Rotate wing around root shoulder to preserve wingspan chord length
      let rootX = wingSide * 0.044;
      let relX = lp.x - rootX;
      let ca = cos(ang);
      let sa = sin(ang);
      let rotX = relX * ca - lp.y * sa * wingSide;
      let rotY = relX * sa * wingSide + lp.y * ca;

      let flapX = rootX + rotX * (1.0 - wristTuck);
      let flapY = rotY + upstroke * 0.036 * jointW * flapAmp;
      let flapZ = lp.z + (1.0 - upstroke) * 0.032 * jointW * flapAmp - upstroke * 0.062 * jointW * flapAmp;

      lp.x = mix(lp.x, flapX, glideBlend);
      lp.y = mix(lp.y + glideY, flapY, glideBlend);
      lp.z = mix(lp.z + glideZ, flapZ, glideBlend);

      // Peregrine-style swept-back wing tuck during steep hawk dives
      if (diveTuck > 0.001) {
        let tx = wingSide * (0.055 + abs(lp.x) * 0.34);
        lp.x = mix(lp.x, tx, diveTuck * (0.35 + 0.65 * jointW));
        lp.z = mix(lp.z, lp.z - (0.30 * jointW + 0.08), diveTuck);
        lp.y = mix(lp.y, lp.y * 0.50 - 0.028 * jointW, diveTuck);
      }

      // Rotate wing normal by matching wing dihedral/stroke angle so dusk rim light catches each beat
      let nAng = mix(wingSide * 0.14, wingSide * ang, glideBlend);
      let nca = cos(nAng);
      let nsa = sin(nAng);
      ln = normalize(vec3<f32>(ln.x * nca - ln.y * nsa, ln.x * nsa + ln.y * nca, ln.z));
    }
  }

  let fwd = normalize(fwdBank.xyz);
  let refUp = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(fwd.y) > 0.95);
  let right0 = normalize(cross(refUp, fwd));
  let up0 = cross(fwd, right0);

  let bank = fwdBank.w;
  let cb = cos(bank);
  let sb = sin(bank);
  let right = right0 * cb + up0 * sb;
  let up = -right0 * sb + up0 * cb;

  let sc = posScale.w;
  var wp = posScale.xyz + (right * lp.x + up * lp.y + fwd * lp.z) * sc;
  var wn = normalize(right * ln.x + up * ln.y + fwd * ln.z);

  var reflFade = 1.0;
  if (mirror < 0.0) {
    let origY = wp.y;
    wp.y = -origY;
    wn.y = -wn.y;
    let time = u.camTime.w;
    // Softened height-modulated ripple shimmer on mirrored birds
    let rip = sin(origY * 2.1 + time * 1.45 + wp.z * 0.52) * 0.16
            + sin(origY * 4.8 - time * 1.9 + wp.x * 0.72) * 0.06;
    wp.x += rip * smoothstep(0.1, 2.8, origY);
    reflFade = smoothstep(0.12, 0.85, origY) * (1.0 - smoothstep(3.5, 20.0, origY) * 0.65);
  }

  var out : BirdOut;
  out.pos = u.viewProj * vec4<f32>(wp, 1.0);
  out.normal = wn;
  out.worldPos = wp;
  out.tint = wingData.w;
  out.reflFade = reflFade;
  out.isHawk = isHawkEff;
  out.focusMask = focusMask;
  return out;
}

@vertex fn vs_bird(
  @location(0) lp : vec3<f32>,
  @location(1) jointW : f32,
  @location(2) wingSide : f32,
  @location(3) ln : vec3<f32>,
  @builtin(instance_index) iid : u32,
) -> BirdOut {
  let b = iid * 3u;
  let wd = birds[b + 2u];
  let isFocused = select(0.0, 1.0, u.viewport.w >= 0.0 && wd.z < 2.95 && abs(f32(iid) - u.viewport.w) < 0.25);
  return bird_vertex_impl(lp, jointW, wingSide, ln, birds[b], birds[b + 1u], wd, 1.0, 0.0, isFocused);
}

@vertex fn vs_bird_refl(
  @location(0) lp : vec3<f32>,
  @location(1) jointW : f32,
  @location(2) wingSide : f32,
  @location(3) ln : vec3<f32>,
  @builtin(instance_index) iid : u32,
) -> BirdOut {
  let b = iid * 3u;
  return bird_vertex_impl(lp, jointW, wingSide, ln, birds[b], birds[b + 1u], birds[b + 2u], -1.0, 0.0, 0.0);
}

@fragment fn fs_bird(in : BirdOut) -> @location(0) vec4<f32> {
  let viewDir = normalize(u.camTime.xyz - in.worldPos);
  let sunDir = normalize(u.sunHawk.xyz);
  let nrm = normalize(in.normal);
  let rim = pow(max(0.0, 1.0 - clamp(abs(dot(nrm, viewDir)), 0.0, 1.0)), 2.2);
  let back = max(0.0, dot(-viewDir, sunDir));
  let sunFace = max(0.0, dot(nrm, sunDir));
  let dist = length(in.worldPos - u.camTime.xyz);

  // Subtle starling plumage darkening with iridescent warmth variation
  var col = mix(vec3<f32>(0.008, 0.005, 0.007), vec3<f32>(0.024, 0.013, 0.014), in.tint);
  if (in.isHawk > 0.5) {
    col = vec3<f32>(0.068, 0.026, 0.018);
  }
  // Warm dusk rim-lighting along sun-facing feather edges
  col += vec3<f32>(0.92, 0.44, 0.24) * rim * (0.18 + back * 0.62 + sunFace * 0.28);

  if (u.viewport.w >= 0.0) {
    if (in.focusMask > 0.5) {
      // Crisp sunlit hero highlight on the followed bird
      col += vec3<f32>(1.15, 0.72, 0.36) * (0.20 + rim * 0.90);
    } else if (in.isHawk < 0.5) {
      // Soft atmospheric depth separation for non-followed background birds
      let bgFade = clamp(0.32 + smoothstep(2.2, 20.0, dist) * 0.32, 0.0, 0.68);
      col = mix(col, vec3<f32>(0.54, 0.31, 0.29), bgFade);
    }
  }

  // Subtle atmospheric dusk haze
  let fog = smoothstep(32.0, 175.0, dist);
  col = mix(col, vec3<f32>(0.62, 0.32, 0.24), fog * 0.55);
  return vec4<f32>(to_display(col), 1.0);
}

@fragment fn fs_bird_refl(in : BirdOut) -> @location(0) vec4<f32> {
  let col = vec3<f32>(0.028, 0.016, 0.022);
  return vec4<f32>(to_display(col), clamp(in.reflFade * 0.42, 0.0, 0.46));
}
`;

const FISH_WGSL = COMMON_UNIFORMS_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read> fishData : array<vec4<f32>>;

struct FishOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
  @location(1) normal : vec3<f32>,
  @location(2) kind : f32,
}

fn fish_vs_impl(lp_in : vec3<f32>, wagW : f32, ln_in : vec3<f32>, iid : u32, wantAbove : bool) -> FishOut {
  let a = fishData[iid * 2u];      // x, y, z, scale
  let b = fishData[iid * 2u + 1u]; // hx, hz, phase, kind
  let kind = b.w;
  let isAbove = kind >= 0.5;
  var out : FishOut;
  if (isAbove != wantAbove) {
    out.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.worldPos = vec3<f32>(0.0);
    out.normal = vec3<f32>(0.0, 1.0, 0.0);
    out.kind = kind;
    return out;
  }

  var lp = lp_in;
  var ln = ln_in;
  let sc = a.w;
  let isBread = kind >= 2.5;
  let isCaught = kind >= 1.5 && kind < 2.5;
  let isHooked = kind >= 0.5 && kind < 1.5;

  if (isBread) {
    // Squash fish mesh into a buoyant bread chunk
    lp = vec3<f32>(lp.x * 1.45, lp.y * 0.72, lp.z * 0.58);
  } else {
    let wagAmp = select(0.11, 0.24, isHooked);
    let wag = select(sin(b.z - lp.z * 3.8) * wagAmp * wagW, 0.02 * sin(b.z), isCaught);
    lp.x += wag;
    if (isCaught) {
      // Lay caught fish flat on its side in the boat bottom
      lp = vec3<f32>(lp.y, lp.x, lp.z);
      ln = vec3<f32>(ln.y, ln.x, ln.z);
    }
  }

  let fl = max(length(b.xy), 1e-4);
  let fwd = vec3<f32>(b.x / fl, 0.0, b.y / fl);
  let right = vec3<f32>(-fwd.z, 0.0, fwd.x);
  let up = vec3<f32>(0.0, 1.0, 0.0);

  var wp = a.xyz + (right * lp.x + up * lp.y + fwd * lp.z) * sc;
  if (isCaught) {
    // Match boat buoyancy bob
    wp.y += sin(u.camTime.w * 1.12) * 0.045;
  }
  let wn = normalize(right * ln.x + up * ln.y + fwd * ln.z);

  out.pos = u.viewProj * vec4<f32>(wp, 1.0);
  out.worldPos = wp;
  out.normal = wn;
  out.kind = kind;
  return out;
}

@vertex fn vs_fish_under(
  @location(0) lp : vec3<f32>,
  @location(1) wagW : f32,
  @location(2) ln : vec3<f32>,
  @builtin(instance_index) iid : u32,
) -> FishOut {
  return fish_vs_impl(lp, wagW, ln, iid, false);
}

@vertex fn vs_fish_above(
  @location(0) lp : vec3<f32>,
  @location(1) wagW : f32,
  @location(2) ln : vec3<f32>,
  @builtin(instance_index) iid : u32,
) -> FishOut {
  return fish_vs_impl(lp, wagW, ln, iid, true);
}

@fragment fn fs_fish_under(in : FishOut) -> @location(0) vec4<f32> {
  let nrm = normalize(in.normal);
  let sunDir = normalize(u.sunHawk.xyz);
  let glint = pow(max(0.0, dot(nrm, normalize(sunDir + vec3<f32>(0.0, 1.0, 0.0)))), 5.0);
  let col = mix(vec3<f32>(0.075, 0.11, 0.13), vec3<f32>(0.28, 0.25, 0.20), clamp(nrm.y * 0.5 + 0.5, 0.0, 1.0))
          + vec3<f32>(0.55, 0.42, 0.28) * glint * 0.35;
  return vec4<f32>(to_display(col), 1.0);
}

@fragment fn fs_fish_above(in : FishOut) -> @location(0) vec4<f32> {
  let nrm = normalize(in.normal);
  let sunDir = normalize(u.sunHawk.xyz);
  let viewDir = normalize(u.camTime.xyz - in.worldPos);
  let rim = pow(max(0.0, 1.0 - clamp(abs(dot(nrm, viewDir)), 0.0, 1.0)), 2.0);
  if (in.kind >= 2.5) {
    // Floating/tossed bread crumb: warm golden tan
    let crumb = vec3<f32>(0.86, 0.64, 0.34) * (0.65 + 0.35 * max(0.0, dot(nrm, sunDir)))
              + vec3<f32>(0.45, 0.28, 0.12) * rim * 0.25;
    return vec4<f32>(to_display(crumb), 1.0);
  }
  // Hooked/reeling & caught boat fish: glistening silver-rose twilight scales
  let lit = 0.45 + 0.55 * max(0.0, dot(nrm, sunDir));
  let col = vec3<f32>(0.46, 0.48, 0.52) * lit + vec3<f32>(0.92, 0.56, 0.34) * rim * 0.45;
  return vec4<f32>(to_display(col), 1.0);
}
`;

const BOAT_WGSL = COMMON_UNIFORMS_WGSL + /* wgsl */ `
struct BoatOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
  @location(1) normal : vec3<f32>,
  @location(2) matId : f32,
  @location(3) reflFade : f32,
}

fn boat_to_world(p_in : vec3<f32>, t : f32) -> vec3<f32> {
  let bob = sin(t * 1.12) * 0.045;
  let roll = sin(t * 0.85 + 0.6) * 0.032;
  let pitch = cos(t * 0.72) * 0.022;
  var p = p_in;
  let cr = cos(roll); let sr = sin(roll);
  let cp = cos(pitch); let sp = sin(pitch);
  p = vec3<f32>(p.x * cr - p.y * sr, p.x * sr + p.y * cr, p.z);
  p = vec3<f32>(p.x, p.y * cp - p.z * sp, p.y * sp + p.z * cp);
  let cy = cos(${BOAT_YAW.toFixed(4)});
  let sy = sin(${BOAT_YAW.toFixed(4)});
  return vec3<f32>(p.x * cy + p.z * sy, p.y + bob, -p.x * sy + p.z * cy)
       + vec3<f32>(${BOAT_POS[0].toFixed(2)}, ${BOAT_POS[1].toFixed(2)}, ${BOAT_POS[2].toFixed(2)});
}

fn animate_rod_tip(rodBend : f32, armPose : f32) -> vec3<f32> {
  let flex = 0.90;
  let tilt = -armPose * 0.14;
  var p = vec3<f32>(0.0, 1.56, 4.35);
  let piv = vec3<f32>(0.0, 0.88, 0.16);
  let d = p - piv;
  let ca = cos(tilt); let sa = sin(tilt);
  p = piv + vec3<f32>(d.x, d.y * ca - d.z * sa, d.y * sa + d.z * ca);
  p.y -= flex * flex * rodBend * 0.92;
  p.z -= flex * flex * rodBend * 0.34;
  return p;
}

fn boat_vs_impl(lp : vec3<f32>, ln : vec3<f32>, matId : f32, mirror : f32) -> BoatOut {
  let t = u.camTime.w;
  let rodBend = u.fisherA.x;
  let bobberY = u.fisherA.y;
  let armPose = u.fisherA.z;
  let bobberXZ = u.fisherB.xy;

  let bob = sin(t * 1.12) * 0.045;
  let roll = sin(t * 0.85 + 0.6) * 0.032;
  let pitch = cos(t * 0.72) * 0.022;
  let cr = cos(roll); let sr = sin(roll);
  let cp = cos(pitch); let sp = sin(pitch);
  let cy = cos(${BOAT_YAW.toFixed(4)});
  let sy = sin(${BOAT_YAW.toFixed(4)});

  var wp : vec3<f32>;
  var wn : vec3<f32>;

  if (matId > 3.5 && matId < 4.5) {
    // Dynamic floating bobber placed directly at physics world coordinates
    wp = vec3<f32>(bobberXZ.x + lp.x, bobberY + lp.y, bobberXZ.y + lp.z);
    wn = ln;
  } else if (matId > 5.25) {
    // Fishing line bobber end locks exactly to dynamic bobber
    wp = vec3<f32>(bobberXZ.x + lp.x, bobberY + 0.04, bobberXZ.y + lp.z);
    wn = ln;
  } else if (matId > 4.75) {
    // Fishing line rod-tip end locks exactly to animated rod tip
    let tip = animate_rod_tip(rodBend, armPose);
    wp = boat_to_world(vec3<f32>(lp.x + tip.x, tip.y, (lp.z - 4.35) + tip.z), t);
    wn = ln;
  } else {
    var p = lp;
    var n = ln;
    if (matId > 1.25 && matId < 1.75) {
      // Old man upper torso/arms/head tilt slightly with cast/reel motion
      let piv = vec3<f32>(0.0, 0.55, -0.45);
      let a = armPose * 0.24;
      let ca = cos(a); let sa = sin(a);
      let d = p - piv;
      p = piv + vec3<f32>(d.x, d.y * ca - d.z * sa, d.y * sa + d.z * ca);
      n = vec3<f32>(n.x, n.y * ca - n.z * sa, n.y * sa + n.z * ca);
    } else if (matId >= 1.95 && matId < 2.96) {
      // Flexible fishing rod arches with rodBend & tilts with armPose
      let flex = clamp(matId - 2.0, 0.0, 1.0);
      let piv = vec3<f32>(0.0, 0.88, 0.16);
      let tilt = -armPose * 0.14;
      let ca = cos(tilt); let sa = sin(tilt);
      let d = p - piv;
      p = piv + vec3<f32>(d.x, d.y * ca - d.z * sa, d.y * sa + d.z * ca);
      p.y -= flex * flex * rodBend * 0.92;
      p.z -= flex * flex * rodBend * 0.34;
    }

    p = vec3<f32>(p.x * cr - p.y * sr, p.x * sr + p.y * cr, p.z);
    p = vec3<f32>(p.x, p.y * cp - p.z * sp, p.y * sp + p.z * cp);
    n = vec3<f32>(n.x * cr - n.y * sr, n.x * sr + n.y * cr, n.z);
    n = vec3<f32>(n.x, n.y * cp - n.z * sp, n.y * sp + n.z * cp);

    wp = vec3<f32>(p.x * cy + p.z * sy, p.y + bob, -p.x * sy + p.z * cy)
       + vec3<f32>(${BOAT_POS[0].toFixed(2)}, ${BOAT_POS[1].toFixed(2)}, ${BOAT_POS[2].toFixed(2)});
    wn = normalize(vec3<f32>(n.x * cy + n.z * sy, n.y, -n.x * sy + n.z * cy));
  }

  var reflFade = 1.0;
  if (mirror < 0.0) {
    let origY = wp.y;
    wp.y = -origY;
    wn.y = -wn.y;
    wp.x += sin(origY * 4.2 + t * 1.8 + wp.z * 0.8) * 0.08 * smoothstep(0.0, 0.8, origY);
    reflFade = smoothstep(-0.05, 0.25, origY) * 0.58;
  }

  var out : BoatOut;
  out.pos = u.viewProj * vec4<f32>(wp, 1.0);
  out.worldPos = wp;
  out.normal = wn;
  out.matId = matId;
  out.reflFade = reflFade;
  return out;
}

@vertex fn vs_boat(@location(0) p : vec3<f32>, @location(1) n : vec3<f32>, @location(2) mat : f32) -> BoatOut {
  return boat_vs_impl(p, n, mat, 1.0);
}

@vertex fn vs_boat_refl(@location(0) p : vec3<f32>, @location(1) n : vec3<f32>, @location(2) mat : f32) -> BoatOut {
  return boat_vs_impl(p, n, mat, -1.0);
}

@fragment fn fs_boat(in : BoatOut) -> @location(0) vec4<f32> {
  let t = u.camTime.w;
  if (in.matId > 2.96 && in.matId < 3.5) {
    let flick = 0.88 + 0.12 * sin(t * 7.3) * sin(t * 11.7 + 0.9);
    let glow = vec3<f32>(2.4, 1.25, 0.42) * flick;
    return vec4<f32>(to_display(glow), 1.0);
  }
  if (in.matId > 3.5 && in.matId < 4.5) {
    return vec4<f32>(to_display(vec3<f32>(0.92, 0.20, 0.14)), 1.0);
  }
  if (in.matId > 4.5) {
    return vec4<f32>(to_display(vec3<f32>(0.55, 0.48, 0.44)), 1.0);
  }
  let viewDir = normalize(u.camTime.xyz - in.worldPos);
  let sunDir = normalize(u.sunHawk.xyz);
  let nrm = normalize(in.normal);
  let rim = pow(max(0.0, 1.0 - clamp(abs(dot(nrm, viewDir)), 0.0, 1.0)), 2.2);
  let dist = length(in.worldPos - u.camTime.xyz);

  var col = vec3<f32>(0.022, 0.013, 0.010); // dark weathered wood
  if (in.matId > 0.5 && in.matId < 1.8) {
    col = vec3<f32>(0.012, 0.009, 0.012); // coat & hat silhouette
  } else if (in.matId >= 1.95 && in.matId <= 2.96) {
    col = vec3<f32>(0.038, 0.026, 0.018); // bamboo/wood fishing rod
  }
  // Warm dusk sun rim + subtle local glow from the bow lantern
  col += vec3<f32>(0.76, 0.36, 0.19) * rim * 0.34;
  let lanD = length(in.worldPos - vec3<f32>(${LANTERN_WORLD[0].toFixed(2)}, 0.92, ${LANTERN_WORLD[1].toFixed(2)}));
  col += vec3<f32>(0.95, 0.46, 0.15) * exp(-lanD * 0.95) * 0.35;

  let fog = smoothstep(42.0, 210.0, dist);
  col = mix(col, vec3<f32>(0.68, 0.38, 0.28), fog * 0.52);
  return vec4<f32>(to_display(col), 1.0);
}

@fragment fn fs_boat_refl(in : BoatOut) -> @location(0) vec4<f32> {
  if (in.matId > 2.96 && in.matId < 3.5) {
    return vec4<f32>(to_display(vec3<f32>(1.9, 0.95, 0.32)), 0.72);
  }
  let col = vec3<f32>(0.016, 0.010, 0.014);
  return vec4<f32>(to_display(col), clamp(in.reflFade, 0.0, 0.55));
}
`;

// 3D relative-airflow slipstream streaks wrapped around camera in a 20m volume
const SLIPSTREAM_WGSL = COMMON_UNIFORMS_WGSL + /* wgsl */ `
struct SlipOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
  @location(1) alpha : f32,
}

@vertex fn vs_slipstream(
  @builtin(vertex_index) vid : u32,
  @builtin(instance_index) iid : u32,
) -> SlipOut {
  let fi = f32(iid);
  let h0 = hash11(fi * 1.37 + 0.13);
  let h1 = hash11(fi * 2.91 + 0.47);
  let h2 = hash11(fi * 4.73 + 0.89);

  let boxSize = 20.0;
  let relV = u.flightVel.xyz;
  let spd = length(relV);
  let airDir = select(vec3<f32>(0.0, 0.0, -1.0), relV / max(spd, 1e-4), spd > 0.05);
  let t = u.camTime.w;
  let cam = u.camTime.xyz;

  // Drift streaks backward along -relVel relative to the flying camera/bird
  let seed = vec3<f32>(h0, h1, h2) * boxSize;
  let drift = -relV * t;
  let local = (fract((seed + drift - cam) / boxSize) - vec3<f32>(0.5)) * boxSize;
  let center = cam + local;

  let streakLen = clamp(0.25 + spd * 0.055, 0.25, 1.8);
  let halfW = mix(0.006, 0.011, clamp(u.flightFx.x, 0.0, 1.0));

  let toCam = normalize(cam - center);
  var side = cross(airDir, toCam);
  let sl = length(side);
  side = select(vec3<f32>(1.0, 0.0, 0.0), side / max(sl, 1e-4), sl > 1e-3);

  var along = array<f32, 6>(-0.5, 0.5, 0.5, -0.5, 0.5, -0.5);
  var across = array<f32, 6>(-1.0, -1.0, 1.0, -1.0, 1.0, 1.0);
  let uA = along[vid];
  let uS = across[vid];
  let wp = center + airDir * (uA * streakLen) + side * (uS * halfW);

  let dist = length(local);
  let edgeFade = (1.0 - smoothstep(7.2, 10.0, max(abs(local.x), max(abs(local.y), abs(local.z)))))
               * smoothstep(1.2, 3.0, dist);

  var out : SlipOut;
  out.pos = u.viewProj * vec4<f32>(wp, 1.0);
  out.uv = vec2<f32>(uA + 0.5, uS);
  out.alpha = u.flightVel.w * edgeFade * (0.55 + 0.45 * h2);
  return out;
}

@fragment fn fs_slipstream(in : SlipOut) -> @location(0) vec4<f32> {
  let tail = sin(clamp(in.uv.x, 0.0, 1.0) * 3.1415927);
  let core = max(0.0, 1.0 - abs(in.uv.y));
  let dive = clamp(u.flightFx.y, 0.0, 1.0);
  let col = mix(vec3<f32>(0.96, 0.86, 0.78), vec3<f32>(1.0, 0.82, 0.58), dive * 0.7);
  let a = tail * core * in.alpha * 0.20;
  return vec4<f32>(col, clamp(a, 0.0, 0.22));
}
`;

// Fullscreen peripheral radial speed streaks + stoop vignette (leaves center hawk clear)
const SPEED_FX_WGSL = COMMON_UNIFORMS_WGSL + /* wgsl */ `
struct FxOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) ndc : vec2<f32>,
}

@vertex fn vs_speed_fx(@builtin(vertex_index) vid : u32) -> FxOut {
  var pts = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  var out : FxOut;
  out.pos = vec4<f32>(pts[vid], 0.0, 1.0);
  out.ndc = pts[vid];
  return out;
}

@fragment fn fs_speed_fx(in : FxOut) -> @location(0) vec4<f32> {
  let speedFx = clamp(u.flightFx.x, 0.0, 1.0);
  let diveFx = clamp(u.flightFx.y, 0.0, 1.0);
  if (speedFx <= 0.01) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }
  let aspect = u.viewport.x / max(u.viewport.y, 1.0);
  let p = vec2<f32>(in.ndc.x * aspect * 0.72, in.ndc.y);
  let r = length(p);
  let ang = atan2(p.y, p.x);
  let t = u.camTime.w;

  // Dynamic peripheral radial anime/wind lines scrolling outward with speed
  let band = floor((ang + 3.1415927) * 22.0);
  let rnd = hash11(band * 1.73 + 0.31);
  let seg = fract(r * (2.6 + rnd * 1.8) - t * (5.2 + speedFx * 6.5) + rnd * 6.283);
  let angLocal = fract((ang + 3.1415927) * 22.0) - 0.5;
  let rayThin = exp(-angLocal * angLocal * (95.0 + rnd * 55.0));
  let segMask = smoothstep(0.55, 0.88, seg) * smoothstep(1.0, 0.90, seg);
  let radialMask = smoothstep(0.56, 1.08, r);
  let lines = rayThin * segMask * radialMask * step(0.66, rnd);

  let vig = smoothstep(0.72, 1.45, r) * (0.04 + diveFx * 0.06) * speedFx;
  let lineCol = mix(vec3<f32>(1.0, 0.90, 0.80), vec3<f32>(1.0, 0.78, 0.48), diveFx * 0.65);
  let col = mix(vec3<f32>(0.06, 0.025, 0.045), lineCol, clamp(lines * 2.2, 0.0, 1.0));
  let alpha = clamp(vig + lines * speedFx * (0.09 + diveFx * 0.09), 0.0, 0.18);
  return vec4<f32>(col, alpha);
}
`;

// ── Renderer Class ───────────────────────────────────────────────────────────

export class FlockWebGPURenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.device = null;
    this.context = null;
    this.format = 'bgra8unorm';
    this.sampleCount = 1;
    this.width = 0;
    this.height = 0;
    this.depthTex = null;
    this.msaaTex = null;
    this.uniformBuf = null;
    this.uniformArr = new Float32Array(UNIFORM_FLOATS);
    this.birdSlot = null;
    this.hawkSlot = null;
    this.treeSlot = null;
    this.fishSlot = null;
    this.hawkArr = new Float32Array(12);
    this.uploadedTreeLen = 0;
    this.enhancedGraphics = false;
    this.aaa = null;
    this.disposed = false;
  }

  setEnhancedGraphics(enabled) {
    const want = Boolean(enabled);
    if (!want) {
      this.enhancedGraphics = false;
      return false;
    }
    if (!this.device || this.disposed) {
      this.enhancedGraphics = false;
      return false;
    }
    if (!this.aaa) {
      try {
        this.aaa = new FlockAAAPipeline(this);
      } catch (err) {
        console.warn('Enhanced AAA graphics init failed; staying on standard renderer.', err);
        this.aaa = null;
        this.enhancedGraphics = false;
        return false;
      }
    } else {
      this.aaa.resetHistory();
    }
    this.enhancedGraphics = Boolean(this.aaa && this.aaa.ready);
    return this.enhancedGraphics;
  }

  async init() {
    if (!navigator.gpu) {
      throw new Error('WebGPU is not available in this browser.');
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      throw new Error('No compatible WebGPU adapter found.');
    }
    const device = await adapter.requestDevice();
    this.device = device;

    const context = this.canvas.getContext('webgpu');
    if (!context) {
      throw new Error('Failed to acquire WebGPU canvas context.');
    }
    this.context = context;
    this.format = navigator.gpu.getPreferredCanvasFormat ? navigator.gpu.getPreferredCanvasFormat() : 'bgra8unorm';
    context.configure({
      device,
      format: this.format,
      alphaMode: 'opaque',
    });

    // Prefer 4x MSAA where supported; fall back cleanly to 1x if creation fails
    this.sampleCount = 4;
    try {
      const testTex = device.createTexture({
        size: [4, 4],
        sampleCount: 4,
        format: this.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      testTex.destroy();
    } catch {
      this.sampleCount = 1;
    }

    this.uniformBuf = device.createBuffer({
      label: 'flock-uniforms',
      size: UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.birdSlot = makeStorageSlot(device, 'flock-birds');
    this.hawkSlot = makeStorageSlot(device, 'flock-hawk');
    this.treeSlot = makeStorageSlot(device, 'flock-trees');
    this.fishSlot = makeStorageSlot(device, 'flock-fish');

    // Static vertex buffers
    const mkVB = (arr, label) => {
      const buf = device.createBuffer({ label, size: arr.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(buf, 0, arr);
      return buf;
    };

    const branchArr = buildBranchCylinderMesh(6);
    this.branchVB = mkVB(branchArr, 'branch-cyl');
    this.branchVertCount = branchArr.length / 3;

    const birdArr = buildBirdMesh();
    this.birdVB = mkVB(birdArr, 'bird-mesh');
    this.birdVertCount = birdArr.length / 8;

    const islandArr = buildIslandMesh(38, 112);
    this.islandVB = mkVB(islandArr, 'island-mesh');
    this.islandVertCount = islandArr.length / 7;

    const waterArr = buildWaterPlaneMesh();
    this.waterVB = mkVB(waterArr, 'water-mesh');
    this.waterVertCount = 6;

    const reeds = buildReedInstances(780);
    this.reedInstVB = mkVB(reeds.floats, 'reed-instances');
    this.reedCount = reeds.count;

    const boatArr = buildFishermanBoatMesh();
    this.boatVB = mkVB(boatArr, 'fisherman-boat-mesh');
    this.boatVertCount = boatArr.length / 7;

    const fishArr = buildFishMesh();
    this.fishVB = mkVB(fishArr, 'fish-mesh');
    this.fishVertCount = fishArr.length / 7;

    // Bind group layouts
    this.bglUniform = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
    });
    this.bglStorage = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });

    this.bgUniform = device.createBindGroup({
      layout: this.bglUniform,
      entries: [{ binding: 0, resource: { buffer: this.uniformBuf } }],
    });
    this._rebuildStorageBindGroups();

    const ms = { count: this.sampleCount };
    const skyMod = device.createShaderModule({ code: SKY_WGSL });
    this.skyPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform] }),
      vertex: { module: skyMod, entryPoint: 'vs_sky' },
      fragment: { module: skyMod, entryPoint: 'fs_sky', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
      multisample: ms,
    });

    const treeMod = device.createShaderModule({ code: TREE_WGSL });
    const treeLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglStorage] });
    const treeVBL = [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }, { shaderLocation: 1, offset: 8, format: 'float32' }] }];

    this.treeReflPipe = device.createRenderPipeline({
      layout: treeLayout,
      vertex: { module: treeMod, entryPoint: 'vs_tree_refl', buffers: treeVBL },
      fragment: { module: treeMod, entryPoint: 'fs_tree_refl', targets: [{ format: this.format, blend: ALPHA_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
      multisample: ms,
    });

    this.treePipe = device.createRenderPipeline({
      layout: treeLayout,
      vertex: { module: treeMod, entryPoint: 'vs_tree', buffers: treeVBL },
      fragment: { module: treeMod, entryPoint: 'fs_tree', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const birdMod = device.createShaderModule({ code: BIRD_WGSL });
    const birdLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglStorage] });
    const birdVBL = [{
      arrayStride: 32,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32' },
        { shaderLocation: 2, offset: 16, format: 'float32' },
        { shaderLocation: 3, offset: 20, format: 'float32x3' },
      ],
    }];

    this.birdReflPipe = device.createRenderPipeline({
      layout: birdLayout,
      vertex: { module: birdMod, entryPoint: 'vs_bird_refl', buffers: birdVBL },
      fragment: { module: birdMod, entryPoint: 'fs_bird_refl', targets: [{ format: this.format, blend: ALPHA_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
      multisample: ms,
    });

    this.birdPipe = device.createRenderPipeline({
      layout: birdLayout,
      vertex: { module: birdMod, entryPoint: 'vs_bird', buffers: birdVBL },
      fragment: { module: birdMod, entryPoint: 'fs_bird', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const waterMod = device.createShaderModule({ code: WATER_WGSL });
    this.waterPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform] }),
      vertex: { module: waterMod, entryPoint: 'vs_water', buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }] },
      fragment: { module: waterMod, entryPoint: 'fs_water', targets: [{ format: this.format, blend: ALPHA_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const islandMod = device.createShaderModule({ code: ISLAND_WGSL });
    this.islandPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform] }),
      vertex: {
        module: islandMod,
        entryPoint: 'vs_island',
        buffers: [{
          arrayStride: 28,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
            { shaderLocation: 2, offset: 24, format: 'float32' },
          ],
        }],
      },
      fragment: { module: islandMod, entryPoint: 'fs_island', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const boatMod = device.createShaderModule({ code: BOAT_WGSL });
    const boatLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform] });
    const boatVBL = [{
      arrayStride: 28,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32' },
      ],
    }];
    this.boatReflPipe = device.createRenderPipeline({
      layout: boatLayout,
      vertex: { module: boatMod, entryPoint: 'vs_boat_refl', buffers: boatVBL },
      fragment: { module: boatMod, entryPoint: 'fs_boat_refl', targets: [{ format: this.format, blend: ALPHA_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
      multisample: ms,
    });
    this.boatPipe = device.createRenderPipeline({
      layout: boatLayout,
      vertex: { module: boatMod, entryPoint: 'vs_boat', buffers: boatVBL },
      fragment: { module: boatMod, entryPoint: 'fs_boat', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const fishMod = device.createShaderModule({ code: FISH_WGSL });
    const fishLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglStorage] });
    const fishVBL = [{
      arrayStride: 28,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32' },
        { shaderLocation: 2, offset: 16, format: 'float32x3' },
      ],
    }];
    this.fishUnderPipe = device.createRenderPipeline({
      layout: fishLayout,
      vertex: { module: fishMod, entryPoint: 'vs_fish_under', buffers: fishVBL },
      fragment: { module: fishMod, entryPoint: 'fs_fish_under', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });
    this.fishAbovePipe = device.createRenderPipeline({
      layout: fishLayout,
      vertex: { module: fishMod, entryPoint: 'vs_fish_above', buffers: fishVBL },
      fragment: { module: fishMod, entryPoint: 'fs_fish_above', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const reedMod = device.createShaderModule({ code: REED_WGSL });
    this.reedPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform] }),
      vertex: {
        module: reedMod,
        entryPoint: 'vs_reed',
        buffers: [{
          arrayStride: 32,
          stepMode: 'instance',
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x4' },
            { shaderLocation: 1, offset: 16, format: 'float32x4' },
          ],
        }],
      },
      fragment: { module: reedMod, entryPoint: 'fs_reed', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const slipMod = device.createShaderModule({ code: SLIPSTREAM_WGSL });
    this.slipstreamPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform] }),
      vertex: { module: slipMod, entryPoint: 'vs_slipstream' },
      fragment: { module: slipMod, entryPoint: 'fs_slipstream', targets: [{ format: this.format, blend: ALPHA_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' },
      multisample: ms,
    });

    const speedFxMod = device.createShaderModule({ code: SPEED_FX_WGSL });
    this.speedFxPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform] }),
      vertex: { module: speedFxMod, entryPoint: 'vs_speed_fx' },
      fragment: { module: speedFxMod, entryPoint: 'fs_speed_fx', targets: [{ format: this.format, blend: ALPHA_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
      multisample: ms,
    });

    this.resize();
  }

  _rebuildStorageBindGroups() {
    this.bgBirds = this.device.createBindGroup({
      layout: this.bglStorage,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this.birdSlot.buffer } },
      ],
    });
    this.bgHawk = this.device.createBindGroup({
      layout: this.bglStorage,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this.hawkSlot.buffer } },
      ],
    });
    this.bgTrees = this.device.createBindGroup({
      layout: this.bglStorage,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this.treeSlot.buffer } },
      ],
    });
    this.bgFish = this.device.createBindGroup({
      layout: this.bglStorage,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this.fishSlot.buffer } },
      ],
    });
  }

  resize() {
    if (!this.device) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor((this.canvas.clientWidth || window.innerWidth) * dpr));
    const h = Math.max(1, Math.floor((this.canvas.clientHeight || window.innerHeight) * dpr));
    if (w === this.width && h === this.height && this.depthTex) return;
    this.width = w;
    this.height = h;
    this.canvas.width = w;
    this.canvas.height = h;
    if (this.depthTex) this.depthTex.destroy();
    if (this.msaaTex) this.msaaTex.destroy();
    this.depthTex = this.device.createTexture({
      size: [w, h],
      sampleCount: this.sampleCount,
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    if (this.sampleCount > 1) {
      this.msaaTex = this.device.createTexture({
        size: [w, h],
        sampleCount: this.sampleCount,
        format: this.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
    } else {
      this.msaaTex = null;
    }
    this.aaa?.resize();
  }

  render(frameArgs) {
    if (this.disposed || !this.device || !this.context) return;
    if (this.enhancedGraphics && this.aaa && this.aaa.ready) {
      this.aaa.render(frameArgs);
      return;
    }
    const { viewProj, invViewProj, camPos, time, birds, birdCount, trees, treeSegCount, telemetry, hawkPose = null, fish = null, fishCount = 0, fisher = null, followBirdIdx = -1, flightFx = null, flightVel = null } = frameArgs;
    this.resize();
    const device = this.device;

    const birdFloats = birdCount * BIRD_STRIDE;
    const treeFloats = treeSegCount * TREE_SEG_STRIDE;
    const fishFloats = fishCount * FISH_STRIDE;
    let rebind = false;
    if (ensureStorageSlot(device, this.birdSlot, birdFloats)) rebind = true;
    if (ensureStorageSlot(device, this.fishSlot, fishFloats)) rebind = true;
    if (ensureStorageSlot(device, this.treeSlot, treeFloats)) {
      rebind = true;
      this.uploadedTreeLen = 0;
    }
    if (rebind) this._rebuildStorageBindGroups();

    if (birds && birdFloats > 0) {
      device.queue.writeBuffer(this.birdSlot.buffer, 0, birds.buffer, birds.byteOffset, Math.min(birdFloats, birds.length) * 4);
    }
    if (fish && fishFloats > 0) {
      device.queue.writeBuffer(this.fishSlot.buffer, 0, fish.buffer, fish.byteOffset, Math.min(fishFloats, fish.length) * 4);
    }
    if (trees && treeFloats > 0 && this.uploadedTreeLen !== treeFloats) {
      device.queue.writeBuffer(this.treeSlot.buffer, 0, trees.buffer, trees.byteOffset, Math.min(treeFloats, trees.length) * 4);
      this.uploadedTreeLen = treeFloats;
    }

    const hawkActive = hawkPose || (telemetry && telemetry[6] > 0.5) ? 1.0 : 0.0;
    if (hawkActive > 0.5) {
      const ha = this.hawkArr;
      if (hawkPose) {
        const fl = Math.hypot(hawkPose.fx, hawkPose.fy, hawkPose.fz) || 1;
        const dtuck = Math.max(0, Math.min(1, Number(hawkPose.diveTuck) || 0));
        ha[0] = hawkPose.x; ha[1] = hawkPose.y; ha[2] = hawkPose.z; ha[3] = 1.42;
        ha[4] = hawkPose.fx / fl; ha[5] = hawkPose.fy / fl; ha[6] = hawkPose.fz / fl; ha[7] = hawkPose.bank;
        ha[8] = hawkPose.wingPhase; ha[9] = hawkPose.wingAmp; ha[10] = 3.0 + dtuck; ha[11] = 0.5;
      } else if (telemetry) {
        const hvx = telemetry[10], hvy = telemetry[11], hvz = telemetry[12];
        const hlen = Math.hypot(hvx, hvy, hvz) || 1;
        const aiDive = Math.max(0, Math.min(1, (-hvy / hlen - 0.12) / 0.55));
        ha[0] = telemetry[7]; ha[1] = telemetry[8]; ha[2] = telemetry[9]; ha[3] = 1.42;
        ha[4] = hvx / hlen; ha[5] = hvy / hlen; ha[6] = hvz / hlen; ha[7] = 0.25 * Math.sin(time * 2.1);
        ha[8] = time * 6.5; ha[9] = aiDive > 0.35 ? 0.18 : 0.88; ha[10] = 3.0 + aiDive; ha[11] = 0.5;
      }
      device.queue.writeBuffer(this.hawkSlot.buffer, 0, ha);
    }

    const u = this.uniformArr;
    u.set(viewProj, 0);
    u.set(invViewProj, 16);
    u[32] = camPos[0]; u[33] = camPos[1]; u[34] = camPos[2]; u[35] = time;
    // Warm dusk sun behind right-center horizon
    u[36] = 0.36; u[37] = 0.14; u[38] = -0.92; u[39] = hawkActive;
    u[40] = this.width; u[41] = this.height; u[42] = 0.008; u[43] = followBirdIdx >= 0 ? followBirdIdx : -1.0;
    if (fisher && fisher.length >= FISHER_LEN) {
      u[44] = fisher[2]; // rodBend
      u[45] = fisher[4]; // bobberY
      u[46] = fisher[7]; // armPose
      u[47] = fisher[8]; // splashPulse
      u[48] = fisher[3]; // bobberX
      u[49] = fisher[5]; // bobberZ
      u[50] = fisher[9]; // splashX
      u[51] = fisher[10]; // splashZ
    } else {
      u[44] = 0.05; u[45] = 0.02; u[46] = 0.0; u[47] = 0.0;
      u[48] = BOBBER_WORLD[0]; u[49] = BOBBER_WORLD[1];
      u[50] = BOBBER_WORLD[0]; u[51] = BOBBER_WORLD[1];
    }
    if (flightFx && flightFx.length >= 4) {
      u[52] = flightFx[0]; u[53] = flightFx[1]; u[54] = flightFx[2]; u[55] = flightFx[3];
    } else {
      u[52] = 0; u[53] = 0; u[54] = 0; u[55] = 0;
    }
    if (flightVel && flightVel.length >= 4) {
      u[56] = flightVel[0]; u[57] = flightVel[1]; u[58] = flightVel[2]; u[59] = flightVel[3];
    } else {
      u[56] = 0; u[57] = 0; u[58] = -1; u[59] = 0;
    }
    device.queue.writeBuffer(this.uniformBuf, 0, u);

    const swapView = this.context.getCurrentTexture().createView();
    const colorAtt = this.sampleCount > 1
      ? {
          view: this.msaaTex.createView(),
          resolveTarget: swapView,
          clearValue: { r: 0.36, g: 0.26, b: 0.36, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'discard',
        }
      : {
          view: swapView,
          clearValue: { r: 0.36, g: 0.26, b: 0.36, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        };

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [colorAtt],
      depthStencilAttachment: {
        view: this.depthTex.createView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });

    // 1. Twilight sky, clouds, distant hills, conifer treeline & horizon mist
    pass.setPipeline(this.skyPipe);
    pass.setBindGroup(0, this.bgUniform);
    pass.draw(3);

    // 2. Inverted-Y planar reflections beneath the lake surface
    if (treeSegCount > 0) {
      pass.setPipeline(this.treeReflPipe);
      pass.setBindGroup(0, this.bgTrees);
      pass.setVertexBuffer(0, this.branchVB);
      pass.draw(this.branchVertCount, treeSegCount);
    }
    if (birdCount > 0) {
      pass.setPipeline(this.birdReflPipe);
      pass.setBindGroup(0, this.bgBirds);
      pass.setVertexBuffer(0, this.birdVB);
      pass.draw(this.birdVertCount, birdCount);
    }
    pass.setPipeline(this.boatReflPipe);
    pass.setBindGroup(0, this.bgUniform);
    pass.setVertexBuffer(0, this.boatVB);
    pass.draw(this.boatVertCount);

    // 2b. Underwater swimming fish (visible through translucent lake water)
    if (fishCount > 0) {
      pass.setPipeline(this.fishUnderPipe);
      pass.setBindGroup(0, this.bgFish);
      pass.setVertexBuffer(0, this.fishVB);
      pass.draw(this.fishVertCount, fishCount);
    }

    // 3. Semi-transparent Fresnel twilight lake water plane
    pass.setPipeline(this.waterPipe);
    pass.setBindGroup(0, this.bgUniform);
    pass.setVertexBuffer(0, this.waterVB);
    pass.draw(this.waterVertCount);

    // 4. Sculpted irregular island + swaying shoreline reeds + wooden boat with old man fishing
    pass.setPipeline(this.islandPipe);
    pass.setBindGroup(0, this.bgUniform);
    pass.setVertexBuffer(0, this.islandVB);
    pass.draw(this.islandVertCount);

    pass.setPipeline(this.reedPipe);
    pass.setBindGroup(0, this.bgUniform);
    pass.setVertexBuffer(0, this.reedInstVB);
    pass.draw(15, this.reedCount);

    pass.setPipeline(this.boatPipe);
    pass.setBindGroup(0, this.bgUniform);
    pass.setVertexBuffer(0, this.boatVB);
    pass.draw(this.boatVertCount);

    // 4b. Above-water fish (reeling/hooked & boat pile) + floating/tossed bread crumbs
    if (fishCount > 0) {
      pass.setPipeline(this.fishAbovePipe);
      pass.setBindGroup(0, this.bgFish);
      pass.setVertexBuffer(0, this.fishVB);
      pass.draw(this.fishVertCount, fishCount);
    }

    // 5. Real 3D tapered bare trees
    if (treeSegCount > 0) {
      pass.setPipeline(this.treePipe);
      pass.setBindGroup(0, this.bgTrees);
      pass.setVertexBuffer(0, this.branchVB);
      pass.draw(this.branchVertCount, treeSegCount);
    }

    // 6. Real 3D instanced articulated flapping birds (+ optional hawk)
    if (birdCount > 0) {
      pass.setPipeline(this.birdPipe);
      pass.setBindGroup(0, this.bgBirds);
      pass.setVertexBuffer(0, this.birdVB);
      pass.draw(this.birdVertCount, birdCount);
    }
    if (hawkActive > 0.5) {
      pass.setPipeline(this.birdPipe);
      pass.setBindGroup(0, this.bgHawk);
      pass.setVertexBuffer(0, this.birdVB);
      pass.draw(this.birdVertCount, 1);
    }

    // 7. Flight slipstream air streaks & peripheral high-speed dive lines
    if (u[59] > 0.01) {
      pass.setPipeline(this.slipstreamPipe);
      pass.setBindGroup(0, this.bgUniform);
      pass.draw(6, 32);
    }
    if (u[52] > 0.01) {
      pass.setPipeline(this.speedFxPipe);
      pass.setBindGroup(0, this.bgUniform);
      pass.draw(3);
    }

    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  dispose() {
    this.disposed = true;
    this.aaa?.dispose();
    this.aaa = null;
    if (this.depthTex) this.depthTex.destroy();
    if (this.msaaTex) this.msaaTex.destroy();
    if (this.uniformBuf) this.uniformBuf.destroy();
    if (this.birdSlot) this.birdSlot.buffer.destroy();
    if (this.hawkSlot) this.hawkSlot.buffer.destroy();
    if (this.treeSlot) this.treeSlot.buffer.destroy();
    if (this.fishSlot) this.fishSlot.buffer.destroy();
    if (this.branchVB) this.branchVB.destroy();
    if (this.birdVB) this.birdVB.destroy();
    if (this.islandVB) this.islandVB.destroy();
    if (this.waterVB) this.waterVB.destroy();
    if (this.reedInstVB) this.reedInstVB.destroy();
    if (this.boatVB) this.boatVB.destroy();
    if (this.fishVB) this.fishVB.destroy();
  }
}
