// Robot Lab 3D — Pure core-spec WebGPU cybernetic skeletal android renderer
// Zero external textures, zero optional features, 4x MSAA with clean 1x fallback.

import {
  BODY_STRIDE,
  JOINT_STRIDE,
  SENSOR_STRIDE,
} from './robot_constants.js';

// Uniform layout: 40 floats = 160 bytes (16-byte aligned)
// [0..15]  viewProj      (mat4x4<f32>)
// [16..31] invViewProj   (mat4x4<f32>)
// [32..35] camTime       (camPos.xyz, time)
// [36..39] sceneInfo     (selectedEntityId, bodyCount, jointCount, sensorCount)
const UNIFORM_FLOATS = 40;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;
const MIN_BUFFER_FLOATS = 64;

const SKELETAL_ROLES = [0, 1, 2, 3, 4, 5, 6, 7, 11, 12, 13];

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

// ── Vector & Winding Helpers ──────────────────────────────────────────────────

function normVec3(x, y, z) {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

function add3(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scale3(a, s) {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function basisFromEuler(rx, ry, rz) {
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // ZYX Euler rotation columns (ex, ey, ez)
  const ex = [cy * cz, cy * sz, -sy];
  const ey = [sx * sy * cz - cx * sz, sx * sy * sz + cx * cz, sx * cy];
  const ez = [cx * sy * cz + sx * sz, cx * sy * sz - sx * cz, cx * cy];
  return [ex, ey, ez];
}

function applyBasis(p, basis, cx, cy, cz) {
  if (!basis) return [p[0] + cx, p[1] + cy, p[2] + cz];
  const [ex, ey, ez] = basis;
  return [
    cx + ex[0] * p[0] + ey[0] * p[1] + ez[0] * p[2],
    cy + ex[1] * p[0] + ey[1] * p[1] + ez[1] * p[2],
    cz + ex[2] * p[0] + ey[2] * p[1] + ez[2] * p[2],
  ];
}

function clampMeshToUnit(buf) {
  for (let i = 0; i < buf.length; i += 9) {
    if (buf[i] > 1.0) buf[i] = 1.0;
    else if (buf[i] < -1.0) buf[i] = -1.0;
    if (buf[i + 1] > 1.0) buf[i + 1] = 1.0;
    else if (buf[i + 1] < -1.0) buf[i + 1] = -1.0;
    if (buf[i + 2] > 1.0) buf[i + 2] = 1.0;
    else if (buf[i + 2] < -1.0) buf[i + 2] = -1.0;
  }
  return new Float32Array(buf);
}

// ── Procedural Geometry Primitives (pos3, norm3, uv2, part1 = 9 floats/vert) ─

function pushVert(buf, x, y, z, nx, ny, nz, u, v, part) {
  buf.push(x, y, z, nx, ny, nz, u, v, part);
}

function pushTriRaw(buf, a, b, c, na, nb, nc, ua, ub, uc, part) {
  pushVert(buf, a[0], a[1], a[2], na[0], na[1], na[2], ua[0], ua[1], part);
  pushVert(buf, b[0], b[1], b[2], nb[0], nb[1], nb[2], ub[0], ub[1], part);
  pushVert(buf, c[0], c[1], c[2], nc[0], nc[1], nc[2], uc[0], uc[1], part);
}

function pushQuadOutFrom(buf, p0, p1, p2, p3, u0, v0, u1, v1, part, refCenter) {
  const ux = p1[0] - p0[0];
  const uy = p1[1] - p0[1];
  const uz = p1[2] - p0[2];
  const vx = p3[0] - p0[0];
  const vy = p3[1] - p0[1];
  const vz = p3[2] - p0[2];
  let n = normVec3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  const qx = (p0[0] + p1[0] + p2[0] + p3[0]) * 0.25 - refCenter[0];
  const qy = (p0[1] + p1[1] + p2[1] + p3[1]) * 0.25 - refCenter[1];
  const qz = (p0[2] + p1[2] + p2[2] + p3[2]) * 0.25 - refCenter[2];
  if (n[0] * qx + n[1] * qy + n[2] * qz < 0) {
    n = [-n[0], -n[1], -n[2]];
    pushTriRaw(buf, p0, p3, p2, n, n, n, [u0, v0], [u0, v1], [u1, v1], part);
    pushTriRaw(buf, p0, p2, p1, n, n, n, [u0, v0], [u1, v1], [u1, v0], part);
  } else {
    pushTriRaw(buf, p0, p1, p2, n, n, n, [u0, v0], [u1, v0], [u1, v1], part);
    pushTriRaw(buf, p0, p2, p3, n, n, n, [u0, v0], [u1, v1], [u0, v1], part);
  }
}

function pushTriOutFrom(buf, a, b, c, part, refCenter) {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  let n = normVec3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  const tx = (a[0] + b[0] + c[0]) / 3 - refCenter[0];
  const ty = (a[1] + b[1] + c[1]) / 3 - refCenter[1];
  const tz = (a[2] + b[2] + c[2]) / 3 - refCenter[2];
  if (n[0] * tx + n[1] * ty + n[2] * tz < 0) {
    n = [-n[0], -n[1], -n[2]];
    pushTriRaw(buf, a, c, b, n, n, n, [0, 0], [0, 1], [1, 0], part);
  } else {
    pushTriRaw(buf, a, b, c, n, n, n, [0, 0], [1, 0], [0, 1], part);
  }
}

function pushTriSmoothOut(buf, a, b, c, na, nb, nc, ua, ub, uc, part, refCenter) {
  const ab = sub3(b, a);
  const ac = sub3(c, a);
  const fn = cross3(ab, ac);
  const tc = [(a[0] + b[0] + c[0]) / 3 - refCenter[0], (a[1] + b[1] + c[1]) / 3 - refCenter[1], (a[2] + b[2] + c[2]) / 3 - refCenter[2]];
  if (dot3(fn, tc) < 0) {
    pushTriRaw(buf, a, c, b, na, nc, nb, ua, uc, ub, part);
  } else {
    pushTriRaw(buf, a, b, c, na, nb, nc, ua, ub, uc, part);
  }
}

function pushQuadOut(buf, p0, p1, p2, p3, u0, v0, u1, v1, part) {
  pushQuadOutFrom(buf, p0, p1, p2, p3, u0, v0, u1, v1, part, [0, 0, 0]);
}

function pushTriOut(buf, a, b, c, part) {
  pushTriOutFrom(buf, a, b, c, part, [0, 0, 0]);
}

// Local-center-oriented box (optional euler rotation + chamfer bevel)
function pushBoxPart(buf, cx, cy, cz, sx, sy, sz, part, rot = null, bevel = 0.0) {
  const basis = rot ? basisFromEuler(rot[0], rot[1], rot[2]) : null;
  const center = [cx, cy, cz];
  const tx = (x, y, z) => applyBasis([x, y, z], basis, cx, cy, cz);

  if (bevel <= 0.001) {
    const v = [
      tx(-sx, -sy, -sz),
      tx(sx, -sy, -sz),
      tx(sx, sy, -sz),
      tx(-sx, sy, -sz),
      tx(-sx, -sy, sz),
      tx(sx, -sy, sz),
      tx(sx, sy, sz),
      tx(-sx, sy, sz),
    ];
    pushQuadOutFrom(buf, v[4], v[5], v[6], v[7], 0, 0, 1, 1, part, center);
    pushQuadOutFrom(buf, v[1], v[0], v[3], v[2], 0, 0, 1, 1, part, center);
    pushQuadOutFrom(buf, v[5], v[1], v[2], v[6], 0, 0, 1, 1, part, center);
    pushQuadOutFrom(buf, v[0], v[4], v[7], v[3], 0, 0, 1, 1, part, center);
    pushQuadOutFrom(buf, v[7], v[6], v[2], v[3], 0, 0, 1, 1, part, center);
    pushQuadOutFrom(buf, v[0], v[1], v[5], v[4], 0, 0, 1, 1, part, center);
    return;
  }

  const b = Math.min(bevel, sx * 0.42, sy * 0.42, sz * 0.42);
  const ix = sx - b;
  const iy = sy - b;
  const iz = sz - b;

  // 6 flat inset faces
  pushQuadOutFrom(buf, tx(-ix, -iy, sz), tx(ix, -iy, sz), tx(ix, iy, sz), tx(-ix, iy, sz), 0, 0, 1, 1, part, center);
  pushQuadOutFrom(buf, tx(ix, -iy, -sz), tx(-ix, -iy, -sz), tx(-ix, iy, -sz), tx(ix, iy, -sz), 0, 0, 1, 1, part, center);
  pushQuadOutFrom(buf, tx(sx, -iy, iz), tx(sx, -iy, -iz), tx(sx, iy, -iz), tx(sx, iy, iz), 0, 0, 1, 1, part, center);
  pushQuadOutFrom(buf, tx(-sx, -iy, -iz), tx(-sx, -iy, iz), tx(-sx, iy, iz), tx(-sx, iy, -iz), 0, 0, 1, 1, part, center);
  pushQuadOutFrom(buf, tx(-ix, sy, iz), tx(ix, sy, iz), tx(ix, sy, -iz), tx(-ix, sy, -iz), 0, 0, 1, 1, part, center);
  pushQuadOutFrom(buf, tx(-ix, -sy, -iz), tx(ix, -sy, -iz), tx(ix, -sy, iz), tx(-ix, -sy, iz), 0, 0, 1, 1, part, center);

  // 12 chamfered edges
  const signs = [-1, 1];
  for (const sA of signs) {
    for (const sB of signs) {
      pushQuadOutFrom(
        buf,
        tx(sA * sx, sB * iy, -iz),
        tx(sA * sx, sB * iy, iz),
        tx(sA * ix, sB * sy, iz),
        tx(sA * ix, sB * sy, -iz),
        0, 0, 1, 1, part, center,
      );
      pushQuadOutFrom(
        buf,
        tx(sA * sx, -iy, sB * iz),
        tx(sA * sx, iy, sB * iz),
        tx(sA * ix, iy, sB * sz),
        tx(sA * ix, -iy, sB * sz),
        0, 0, 1, 1, part, center,
      );
      pushQuadOutFrom(
        buf,
        tx(-ix, sA * sy, sB * iz),
        tx(ix, sA * sy, sB * iz),
        tx(ix, sA * iy, sB * sz),
        tx(-ix, sA * iy, sB * sz),
        0, 0, 1, 1, part, center,
      );
    }
  }

  // 8 corner bevel tris
  for (const sX of signs) {
    for (const sY of signs) {
      for (const sZ of signs) {
        pushTriOutFrom(
          buf,
          tx(sX * sx, sY * iy, sZ * iz),
          tx(sX * ix, sY * sy, sZ * iz),
          tx(sX * ix, sY * iy, sZ * sz),
          part,
          center,
        );
      }
    }
  }
}

// Lofted tapered rectangular beam between p0 and p1 with outward winding from midpoint
function pushTaperedBoxPart(buf, p0, p1, w0, d0, w1, d1, part, rightHint = null) {
  const axis = sub3(p1, p0);
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (len < 1e-5) return;
  const ey = scale3(axis, 1 / len);
  let ref = rightHint || (Math.abs(ey[0]) < 0.85 ? [1, 0, 0] : [0, 0, 1]);
  let ex = cross3(ey, ref);
  if (Math.hypot(ex[0], ex[1], ex[2]) < 1e-4) {
    ref = [0, 0, 1];
    ex = cross3(ey, ref);
  }
  ex = normVec3(ex[0], ex[1], ex[2]);
  const ez = normVec3(...cross3(ex, ey));

  const ring = (c, w, d) => [
    add3(add3(c, scale3(ex, -w)), scale3(ez, -d)),
    add3(add3(c, scale3(ex, w)), scale3(ez, -d)),
    add3(add3(c, scale3(ex, w)), scale3(ez, d)),
    add3(add3(c, scale3(ex, -w)), scale3(ez, d)),
  ];

  const r0 = ring(p0, w0, d0);
  const r1 = ring(p1, w1, d1);
  const center = scale3(add3(p0, p1), 0.5);

  for (let i = 0; i < 4; i += 1) {
    const j = (i + 1) % 4;
    pushQuadOutFrom(buf, r0[i], r0[j], r1[j], r1[i], 0, 0, 1, 1, part, center);
  }
  pushQuadOutFrom(buf, r0[3], r0[2], r0[1], r0[0], 0, 0, 1, 1, part, center);
  pushQuadOutFrom(buf, r1[0], r1[1], r1[2], r1[3], 0, 0, 1, 1, part, center);
}

// Tapered cylinder / hydraulic piston rod between p0 and p1
function pushCylPart(buf, p0, p1, r0, r1, segs, part, cap0 = true, cap1 = true) {
  const axis = sub3(p1, p0);
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (len < 1e-5) return;
  const ey = scale3(axis, 1 / len);
  const ref = Math.abs(ey[1]) > 0.88 ? [0, 0, 1] : [0, 1, 0];
  const ex = normVec3(...cross3(ref, ey));
  const ez = normVec3(...cross3(ey, ex));
  const center = scale3(add3(p0, p1), 0.5);

  const dr = r0 - r1;
  const slope = Math.hypot(len, dr) || 1;
  const nr = len / slope;
  const ny = dr / slope;

  for (let i = 0; i < segs; i += 1) {
    const u0 = i / segs;
    const u1 = (i + 1) / segs;
    const a0 = u0 * Math.PI * 2;
    const a1 = u1 * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);

    const d0 = add3(scale3(ex, c0), scale3(ez, s0));
    const d1 = add3(scale3(ex, c1), scale3(ez, s1));

    const v00 = add3(p0, scale3(d0, r0));
    const v10 = add3(p0, scale3(d1, r0));
    const v11 = add3(p1, scale3(d1, r1));
    const v01 = add3(p1, scale3(d0, r1));

    const n0 = normVec3(...add3(scale3(d0, nr), scale3(ey, ny)));
    const n1 = normVec3(...add3(scale3(d1, nr), scale3(ey, ny)));

    pushTriSmoothOut(buf, v00, v10, v11, n0, n1, n1, [u0, 0], [u1, 0], [u1, 1], part, center);
    pushTriSmoothOut(buf, v00, v11, v01, n0, n1, n0, [u0, 0], [u1, 1], [u0, 1], part, center);

    if (cap0 && r0 > 1e-4) {
      const nCap = scale3(ey, -1);
      pushTriSmoothOut(buf, p0, v10, v00, nCap, nCap, nCap, [0.5, 0.5], [u1, 0], [u0, 0], part, center);
    }
    if (cap1 && r1 > 1e-4) {
      pushTriSmoothOut(buf, p1, v01, v11, ey, ey, ey, [0.5, 0.5], [u0, 1], [u1, 1], part, center);
    }
  }
}

// Smooth curved tube along 3D polyline using parallel-transport frames
// radii[i] can be a scalar radius or [rn, rb] elliptical cross-section
function pushCurvedTubePart(buf, pts, radii, segs, part, capEnds = true, initNormalHint = null) {
  const count = pts.length;
  if (count < 2) return;

  const tangents = [];
  for (let i = 0; i < count; i += 1) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(count - 1, i + 1)];
    tangents.push(normVec3(next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]));
  }

  const normals = [];
  const binormals = [];
  let n0 = initNormalHint
    ? [...initNormalHint]
    : (Math.abs(tangents[0][1]) < 0.85 ? [0, 1, 0] : [1, 0, 0]);
  const d0 = dot3(n0, tangents[0]);
  n0 = normVec3(n0[0] - tangents[0][0] * d0, n0[1] - tangents[0][1] * d0, n0[2] - tangents[0][2] * d0);
  normals.push(n0);
  binormals.push(normVec3(...cross3(tangents[0], n0)));

  for (let i = 1; i < count; i += 1) {
    const ti = tangents[i];
    const prevN = normals[i - 1];
    const proj = dot3(prevN, ti);
    let ni = [prevN[0] - ti[0] * proj, prevN[1] - ti[1] * proj, prevN[2] - ti[2] * proj];
    if (Math.hypot(ni[0], ni[1], ni[2]) < 1e-4) {
      ni = Math.abs(ti[1]) < 0.85 ? [0, 1, 0] : [1, 0, 0];
      const p2 = dot3(ni, ti);
      ni = [ni[0] - ti[0] * p2, ni[1] - ti[1] * p2, ni[2] - ti[2] * p2];
    }
    ni = normVec3(ni[0], ni[1], ni[2]);
    normals.push(ni);
    binormals.push(normVec3(...cross3(ti, ni)));
  }

  const getRad = (idx) => {
    const r = radii[Math.min(idx, radii.length - 1)];
    return Array.isArray(r) ? r : [r, r];
  };

  for (let i = 0; i < count - 1; i += 1) {
    const pA = pts[i];
    const pB = pts[i + 1];
    const [rnA, rbA] = getRad(i);
    const [rnB, rbB] = getRad(i + 1);
    const nA = normals[i], bA = binormals[i];
    const nB = normals[i + 1], bB = binormals[i + 1];
    const v0 = i / (count - 1);
    const v1 = (i + 1) / (count - 1);
    const segCenter = scale3(add3(pA, pB), 0.5);

    for (let s = 0; s < segs; s += 1) {
      const u0 = s / segs;
      const u1 = (s + 1) / segs;
      const th0 = u0 * Math.PI * 2;
      const th1 = u1 * Math.PI * 2;
      const c0 = Math.cos(th0), s0 = Math.sin(th0);
      const c1 = Math.cos(th1), s1 = Math.sin(th1);

      const q00 = add3(pA, add3(scale3(nA, rnA * c0), scale3(bA, rbA * s0)));
      const q10 = add3(pA, add3(scale3(nA, rnA * c1), scale3(bA, rbA * s1)));
      const q11 = add3(pB, add3(scale3(nB, rnB * c1), scale3(bB, rbB * s1)));
      const q01 = add3(pB, add3(scale3(nB, rnB * c0), scale3(bB, rbB * s0)));

      const nr00 = normVec3(...add3(scale3(nA, c0 / Math.max(rnA, 1e-4)), scale3(bA, s0 / Math.max(rbA, 1e-4))));
      const nr10 = normVec3(...add3(scale3(nA, c1 / Math.max(rnA, 1e-4)), scale3(bA, s1 / Math.max(rbA, 1e-4))));
      const nr11 = normVec3(...add3(scale3(nB, c1 / Math.max(rnB, 1e-4)), scale3(bB, s1 / Math.max(rbB, 1e-4))));
      const nr01 = normVec3(...add3(scale3(nB, c0 / Math.max(rnB, 1e-4)), scale3(bB, s0 / Math.max(rbB, 1e-4))));

      pushTriSmoothOut(buf, q00, q10, q11, nr00, nr10, nr11, [u0, v0], [u1, v0], [u1, v1], part, segCenter);
      pushTriSmoothOut(buf, q00, q11, q01, nr00, nr11, nr01, [u0, v0], [u1, v1], [u0, v1], part, segCenter);
    }
  }

  if (capEnds) {
    const capOne = (idx, flip) => {
      const c = pts[idx];
      const [rn, rb] = getRad(idx);
      const nR = normals[idx];
      const bR = binormals[idx];
      const capN = scale3(tangents[idx], flip ? -1 : 1);
      const refC = add3(c, scale3(capN, -0.02));
      for (let s = 0; s < segs; s += 1) {
        const th0 = (s / segs) * Math.PI * 2;
        const th1 = ((s + 1) / segs) * Math.PI * 2;
        const p0 = add3(c, add3(scale3(nR, rn * Math.cos(th0)), scale3(bR, rb * Math.sin(th0))));
        const p1 = add3(c, add3(scale3(nR, rn * Math.cos(th1)), scale3(bR, rb * Math.sin(th1))));
        pushTriSmoothOut(buf, c, p0, p1, capN, capN, capN, [0.5, 0.5], [0, 1], [1, 1], part, refC);
      }
    };
    capOne(0, true);
    capOne(count - 1, false);
  }
}

// Ellipsoid sphere with outward normals relative to its own center
function pushSpherePart(buf, cx, cy, cz, rx, ry, rz, lonSegs, latSegs, part) {
  const center = [cx, cy, cz];
  const irx = 1 / Math.max(rx, 1e-4);
  const iry = 1 / Math.max(ry, 1e-4);
  const irz = 1 / Math.max(rz, 1e-4);

  for (let lat = 0; lat < latSegs; lat += 1) {
    const v0 = lat / latSegs;
    const v1 = (lat + 1) / latSegs;
    const phi0 = v0 * Math.PI;
    const phi1 = v1 * Math.PI;
    const sp0 = Math.sin(phi0), cp0 = Math.cos(phi0);
    const sp1 = Math.sin(phi1), cp1 = Math.cos(phi1);

    for (let lon = 0; lon < lonSegs; lon += 1) {
      const u0 = lon / lonSegs;
      const u1 = (lon + 1) / lonSegs;
      const th0 = u0 * Math.PI * 2;
      const th1 = u1 * Math.PI * 2;
      const c0 = Math.cos(th0), s0 = Math.sin(th0);
      const c1 = Math.cos(th1), s1 = Math.sin(th1);

      const d00 = [sp0 * c0, cp0, sp0 * s0];
      const d10 = [sp0 * c1, cp0, sp0 * s1];
      const d11 = [sp1 * c1, cp1, sp1 * s1];
      const d01 = [sp1 * c0, cp1, sp1 * s0];

      const p00 = [cx + d00[0] * rx, cy + d00[1] * ry, cz + d00[2] * rz];
      const p10 = [cx + d10[0] * rx, cy + d10[1] * ry, cz + d10[2] * rz];
      const p11 = [cx + d11[0] * rx, cy + d11[1] * ry, cz + d11[2] * rz];
      const p01 = [cx + d01[0] * rx, cy + d01[1] * ry, cz + d01[2] * rz];

      const n00 = normVec3(d00[0] * irx, d00[1] * iry, d00[2] * irz);
      const n10 = normVec3(d10[0] * irx, d10[1] * iry, d10[2] * irz);
      const n11 = normVec3(d11[0] * irx, d11[1] * iry, d11[2] * irz);
      const n01 = normVec3(d01[0] * irx, d01[1] * iry, d01[2] * irz);

      if (lat > 0) {
        pushTriSmoothOut(buf, p00, p10, p11, n00, n10, n11, [u0, v0], [u1, v0], [u1, v1], part, center);
      }
      if (lat < latSegs - 1) {
        pushTriSmoothOut(buf, p00, p11, p01, n00, n11, n01, [u0, v0], [u1, v1], [u0, v1], part, center);
      }
    }
  }
}

// ── 11 Sculpted Skeletal Android Meshes (fit inside [-1..1]^3) ──────────────
// Material parts:
//   0 = Ceramic bone-white armor plates
//   1 = Matte carbon / gunmetal endoskeleton
//   2 = Safety-orange hydraulic pistons & inner ribs
//   3 = Brushed titanium / chrome trim
//   4 = Deep matte cavity / eye socket / visor interior

// role == 2: Sculpted Skull / Head (+Z face, +Y top)
function buildSkullMesh() {
  const buf = [];

  // Cranium dome (ceramic bone-white)
  pushSpherePart(buf, 0, 0.25, -0.06, 0.72, 0.67, 0.80, 20, 14, 0);
  // Occipital armor crest on back of skull
  pushSpherePart(buf, 0, 0.14, -0.38, 0.56, 0.48, 0.48, 14, 10, 0);
  // Dark carbon brainstem base under cranium
  pushCylPart(buf, [0, -0.78, -0.22], [0, -0.10, -0.20], 0.25, 0.36, 12, 1);

  // Subtle cranial sagittal seam ridge (ceramic)
  pushBoxPart(buf, 0, 0.72, -0.08, 0.11, 0.20, 0.52, 0, [0.15, 0, 0], 0.04);

  // Brow ridge arch (+Z front)
  const browPts = [
    [-0.56, 0.20, 0.34],
    [-0.38, 0.28, 0.58],
    [-0.14, 0.25, 0.69],
    [0.0, 0.21, 0.72],
    [0.14, 0.25, 0.69],
    [0.38, 0.28, 0.58],
    [0.56, 0.20, 0.34],
  ];
  pushCurvedTubePart(buf, browPts, [[0.08, 0.08], [0.11, 0.10], [0.12, 0.11], [0.11, 0.11], [0.12, 0.11], [0.11, 0.10], [0.08, 0.08]], 8, 0, true, [0, 1, 0]);

  // Mid-face upper maxilla mask (ceramic)
  pushBoxPart(buf, 0, -0.10, 0.42, 0.48, 0.26, 0.32, 0, [0.12, 0, 0], 0.08);
  // Forehead faceplate inset panel
  pushBoxPart(buf, 0, 0.42, 0.52, 0.38, 0.18, 0.18, 0, [-0.36, 0, 0], 0.06);

  // Zygomatic cheekbones (left & right)
  for (const s of [-1, 1]) {
    pushTaperedBoxPart(buf, [s * 0.64, -0.04, 0.08], [s * 0.46, -0.16, 0.58], 0.11, 0.14, 0.16, 0.15, 0, [0, 1, 0]);
    pushSpherePart(buf, s * 0.46, -0.12, 0.52, 0.17, 0.12, 0.16, 10, 8, 0);

    // Deep recessed dark eye socket cavity (part 4)
    pushSpherePart(buf, s * 0.29, 0.05, 0.60, 0.19, 0.14, 0.17, 14, 10, 4);
    // Subtle dark titanium rim around eye socket
    pushBoxPart(buf, s * 0.29, -0.09, 0.62, 0.17, 0.03, 0.09, 1, [0.1, 0, s * -0.12], 0.01);

    // Dark carbon temporal side-plate
    pushBoxPart(buf, s * 0.66, 0.16, -0.10, 0.09, 0.28, 0.36, 1, [0, 0, s * 0.12], 0.03);
    // Brushed titanium ear joint rotary disc
    pushCylPart(buf, [s * 0.67, 0.02, -0.12], [s * 0.80, 0.02, -0.12], 0.18, 0.14, 14, 3);
    pushCylPart(buf, [s * 0.78, 0.02, -0.12], [s * 0.84, 0.02, -0.12], 0.09, 0.07, 10, 1);

    // Safety-orange temple sensor accent bar
    pushBoxPart(buf, s * 0.66, 0.32, 0.16, 0.07, 0.05, 0.20, 2, [0.22, s * 0.24, 0], 0.02);
    // Orange mandible damper strut from ear hinge to jaw corner
    pushCylPart(buf, [s * 0.58, -0.12, -0.12], [s * 0.48, -0.46, 0.16], 0.042, 0.038, 8, 2);
    // Carbon jaw hinge linkage behind damper
    pushCylPart(buf, [s * 0.54, -0.08, -0.18], [s * 0.44, -0.44, 0.06], 0.052, 0.046, 8, 1);
  }

  // Dark triangular nasal cavity (part 4)
  pushTaperedBoxPart(buf, [0, -0.26, 0.66], [0, 0.02, 0.68], 0.11, 0.12, 0.025, 0.07, 4, [1, 0, 0]);
  // Dark mouth recess behind robotic teeth (part 4)
  pushBoxPart(buf, 0, -0.50, 0.50, 0.26, 0.11, 0.12, 4, [0, 0, 0], 0.02);

  // Tapered ceramic mandible / jaw sweeping from hinges to chin
  const jawPts = [
    [-0.50, -0.20, -0.06],
    [-0.44, -0.54, 0.14],
    [-0.28, -0.72, 0.44],
    [0.0, -0.76, 0.58],
    [0.28, -0.72, 0.44],
    [0.44, -0.54, 0.14],
    [0.50, -0.20, -0.06],
  ];
  pushCurvedTubePart(buf, jawPts, [[0.09, 0.09], [0.10, 0.11], [0.11, 0.13], [0.12, 0.15], [0.11, 0.13], [0.10, 0.11], [0.09, 0.09]], 8, 0, true, [0, 1, 0]);
  // Sculpted chin armor block
  pushBoxPart(buf, 0, -0.72, 0.56, 0.22, 0.14, 0.17, 0, [-0.14, 0, 0], 0.05);

  // Segmented robotic teeth bar (titanium upper/lower teeth)
  for (let ti = -3; ti <= 3; ti += 1) {
    const tx = ti * 0.062;
    const tz = 0.62 - Math.abs(ti) * 0.022;
    pushBoxPart(buf, tx, -0.45, tz, 0.024, 0.048, 0.032, 3, [0, 0, 0], 0.004);
    pushBoxPart(buf, tx, -0.54, tz - 0.01, 0.022, 0.040, 0.028, 3, [0, 0, 0], 0.004);
  }

  // Safety-orange occipital cable loop on back of skull
  const occPts = [
    [-0.22, -0.26, -0.56],
    [-0.14, -0.46, -0.60],
    [0.14, -0.46, -0.60],
    [0.22, -0.26, -0.56],
  ];
  pushCurvedTubePart(buf, occPts, [0.042, 0.042, 0.042, 0.042], 8, 2, true);

  return clampMeshToUnit(buf);
}

// role == 1: Ribbed Cybernetic Torso (open negative space between 5 pairs of ribs!)
function buildTorsoMesh() {
  const buf = [];

  // Dark carbon lower waist ring connecting cleanly to lumbar gimbal
  pushCylPart(buf, [0, -0.96, -0.02], [0, -0.68, -0.02], 0.44, 0.50, 14, 1);
  pushCylPart(buf, [0, -0.82, -0.02], [0, -0.74, -0.02], 0.53, 0.53, 14, 2);

  // Dark central endoskeleton spine core & mediastinum column (visual depth inside ribs)
  pushCylPart(buf, [0, -0.74, -0.18], [0, 0.72, -0.14], 0.20, 0.22, 12, 1);

  // Segmented thoracic spine column down back (-Z)
  for (let vi = 0; vi < 6; vi += 1) {
    const vy = -0.66 + vi * 0.26;
    const vz = -0.58 - Math.sin((vi / 5) * Math.PI) * 0.14;
    pushBoxPart(buf, 0, vy, vz, 0.18, 0.088, 0.17, 1, [0.12, 0, 0], 0.03);
    // Spinous ceramic dorsal fin
    pushBoxPart(buf, 0, vy - 0.01, vz - 0.14, 0.06, 0.065, 0.09, 0, [-0.35, 0, 0], 0.02);
    if (vi < 5) {
      pushCylPart(buf, [0, vy + 0.09, vz + 0.02], [0, vy + 0.17, vz + 0.02], 0.14, 0.14, 10, 2);
    }
  }

  // Sculpted ceramic sternum shield on +Z front
  // Upper manubrium plate
  pushTaperedBoxPart(buf, [0, 0.34, 0.72], [0, 0.80, 0.62], 0.24, 0.11, 0.44, 0.12, 0, [1, 0, 0]);
  // Central sternum crest plate
  pushTaperedBoxPart(buf, [0, -0.52, 0.68], [0, 0.38, 0.74], 0.17, 0.10, 0.26, 0.12, 0, [1, 0, 0]);
  // Beveled ceramic chest ridge plates (left/right pectorals accenting the sternum)
  for (const s of [-1, 1]) {
    pushBoxPart(buf, s * 0.34, 0.46, 0.62, 0.26, 0.17, 0.12, 0, [-0.14, s * -0.28, s * 0.08], 0.05);
    // Safety-orange sternal seam indicator accent
    pushBoxPart(buf, s * 0.13, 0.16, 0.83, 0.028, 0.22, 0.03, 2, [0, 0, s * -0.05], 0.008);
  }
  // Titanium sternum core clasp
  pushBoxPart(buf, 0, 0.46, 0.82, 0.13, 0.08, 0.05, 3, [0, 0, 0], 0.02);

  // Sweeping ceramic clavicles from sternum to shoulder sockets
  for (const s of [-1, 1]) {
    const clavPts = [
      [s * 0.18, 0.74, 0.66],
      [s * 0.48, 0.84, 0.44],
      [s * 0.76, 0.86, 0.14],
      [s * 0.90, 0.78, -0.08],
    ];
    pushCurvedTubePart(buf, clavPts, [[0.09, 0.08], [0.10, 0.08], [0.11, 0.09], [0.10, 0.09]], 8, 0, true, [0, 1, 0]);

    // Upper back ceramic scapula wing
    pushBoxPart(buf, s * 0.46, 0.44, -0.60, 0.27, 0.28, 0.10, 0, [0.16, s * 0.30, s * -0.16], 0.04);
    // Titanium shoulder socket ring
    pushCylPart(buf, [s * 0.76, 0.66, -0.06], [s * 0.96, 0.66, -0.06], 0.20, 0.16, 12, 3);
    pushCylPart(buf, [s * 0.72, 0.66, -0.06], [s * 0.78, 0.66, -0.06], 0.22, 0.22, 12, 1);

    // 5 pairs of curved sweeping ribs with real open negative space between them!
    const ribHeights = [0.50, 0.26, 0.02, -0.22, -0.46];
    const ribWidths = [0.88, 0.93, 0.89, 0.80, 0.68];
    const ribFrontZ = [0.64, 0.66, 0.64, 0.56, 0.46];

    for (let ri = 0; ri < 5; ri += 1) {
      const yBack = ribHeights[ri] + 0.08;
      const ySide = ribHeights[ri];
      const yFront = ribHeights[ri] - 0.08;
      const wMax = ribWidths[ri];
      const zFront = ribFrontZ[ri];

      // Outer sweeping ceramic rib arch
      const outerPts = [
        [s * 0.16, yBack, -0.62],
        [s * (wMax * 0.64), yBack - 0.01, -0.48],
        [s * wMax, ySide, -0.04],
        [s * (wMax * 0.78), yFront + 0.02, zFront * 0.66],
        [s * 0.20, yFront, zFront],
      ];
      const outerPart = ri % 2 === 0 ? 0 : 2;
      const innerPart = ri % 2 === 0 ? 2 : 0;
      pushCurvedTubePart(buf, outerPts, [[0.065, 0.05], [0.072, 0.052], [0.074, 0.052], [0.068, 0.048], [0.058, 0.045]], 7, outerPart, true, [0, 1, 0]);

      // Paired inner contrast arch tucked slightly inside/below each rib
      const innerPts = [
        [s * 0.16, yBack - 0.06, -0.52],
        [s * (wMax * 0.56), yBack - 0.07, -0.38],
        [s * (wMax * 0.86), ySide - 0.06, -0.02],
        [s * (wMax * 0.66), yFront - 0.05, zFront * 0.58],
        [s * 0.18, yFront - 0.06, zFront * 0.90],
      ];
      pushCurvedTubePart(buf, innerPts, [[0.042, 0.036], [0.044, 0.038], [0.046, 0.038], [0.044, 0.036], [0.038, 0.034]], 6, innerPart, true, [0, 1, 0]);
    }

    // Twin safety-orange oblique hydraulic pistons connecting lower ribs to waist ring
    pushCylPart(buf, [s * 0.48, -0.84, 0.18], [s * 0.66, -0.32, 0.08], 0.052, 0.046, 8, 2);
    pushCylPart(buf, [s * 0.46, -0.86, 0.18], [s * 0.54, -0.64, 0.14], 0.066, 0.066, 8, 3);
    // Posterior dorsal hydraulic strut
    pushCylPart(buf, [s * 0.18, -0.56, -0.52], [s * 0.52, 0.34, -0.54], 0.048, 0.042, 8, 2);
    pushCylPart(buf, [s * 0.24, -0.36, -0.52], [s * 0.32, -0.16, -0.53], 0.062, 0.062, 8, 3);
  }

  return clampMeshToUnit(buf);
}

// role == 0: Skeletal Pelvis
function buildPelvisMesh() {
  const buf = [];

  // Dark carbon sacral core & central pelvic frame
  pushBoxPart(buf, 0, 0.16, -0.18, 0.34, 0.54, 0.36, 1, [0.1, 0, 0], 0.06);
  // Horizontal hip axle housing spanning left-to-right
  pushCylPart(buf, [-0.88, -0.24, -0.02], [0.88, -0.24, -0.02], 0.20, 0.20, 14, 1);
  // Upper lumbar receiver ring
  pushCylPart(buf, [0, 0.58, -0.04], [0, 0.90, -0.04], 0.34, 0.30, 14, 3);

  // V-shaped sculpted ceramic front pubic arch / codpiece shield
  pushTaperedBoxPart(buf, [0, -0.78, 0.26], [0, 0.24, 0.54], 0.18, 0.14, 0.40, 0.18, 0, [1, 0, 0]);
  pushBoxPart(buf, 0, -0.52, 0.02, 0.20, 0.28, 0.32, 1, [0, 0, 0], 0.04);

  // Ceramic sacral rear armor plate
  pushTaperedBoxPart(buf, [0, -0.44, -0.58], [0, 0.52, -0.48], 0.22, 0.11, 0.42, 0.14, 0, [1, 0, 0]);

  for (const s of [-1, 1]) {
    // Flared sculpted ceramic iliac crest wings
    const wingPts = [
      [s * 0.26, 0.32, -0.54],
      [s * 0.72, 0.62, -0.22],
      [s * 0.92, 0.56, 0.16],
      [s * 0.76, 0.26, 0.52],
      [s * 0.34, 0.10, 0.56],
    ];
    pushCurvedTubePart(buf, wingPts, [[0.14, 0.10], [0.18, 0.12], [0.19, 0.13], [0.16, 0.12], [0.14, 0.10]], 8, 0, true, [0, 1, 0]);
    // Iliac armor flange filling the hip crest
    pushBoxPart(buf, s * 0.68, 0.22, 0.04, 0.20, 0.32, 0.40, 0, [0.12, s * -0.18, s * -0.22], 0.06);

    // Brushed titanium hip socket drums
    pushCylPart(buf, [s * 0.72, -0.24, -0.02], [s * 0.96, -0.24, -0.02], 0.29, 0.24, 14, 3);
    pushCylPart(buf, [s * 0.92, -0.24, -0.02], [s * 0.99, -0.24, -0.02], 0.15, 0.12, 12, 1);

    // Safety-orange hydraulic hip pistons (anterior & posterior)
    pushCylPart(buf, [s * 0.36, -0.54, 0.34], [s * 0.80, 0.18, 0.34], 0.070, 0.062, 8, 2);
    pushCylPart(buf, [s * 0.30, -0.34, -0.44], [s * 0.74, 0.28, -0.24], 0.066, 0.058, 8, 2);
  }

  return clampMeshToUnit(buf);
}

// role == 12: Compact Actuator / Spine Gimbal (~0.68x visual scale inside collider)
function buildActuatorMesh() {
  const buf = [];

  // Dark carbon central gimbal drum
  pushCylPart(buf, [0, -0.66, 0], [0, 0.66, 0], 0.56, 0.56, 16, 1);
  // Central waist pinch ring
  pushCylPart(buf, [0, -0.20, 0], [0, 0.20, 0], 0.68, 0.68, 16, 2);
  // Titanium end-cap flanges
  pushCylPart(buf, [0, 0.50, 0], [0, 0.76, 0], 0.64, 0.46, 16, 3);
  pushCylPart(buf, [0, -0.76, 0], [0, -0.50, 0], 0.46, 0.64, 16, 3);

  // Lateral cross-yoke discs & micro hydraulic pistons
  for (const s of [-1, 1]) {
    pushCylPart(buf, [s * 0.42, 0, 0], [s * 0.74, 0, 0], 0.30, 0.24, 12, 3);
    pushCylPart(buf, [s * 0.52, -0.54, 0.24], [s * 0.52, 0.54, 0.24], 0.088, 0.088, 8, 2);
    pushCylPart(buf, [s * 0.52, -0.54, -0.24], [s * 0.52, 0.54, -0.24], 0.088, 0.088, 8, 2);
  }

  return clampMeshToUnit(buf);
}

// role == 3: Upper Arm (deltoid cap + humerus armor + carbon frame + orange bicep piston)
function buildUpperArmMesh() {
  const buf = [];

  // Dark carbon inner double-strut humerus frame
  pushCylPart(buf, [-0.14, -0.88, -0.06], [-0.14, 0.72, -0.04], 0.16, 0.18, 10, 1);
  pushCylPart(buf, [0.14, -0.88, 0.08], [0.14, 0.66, 0.06], 0.14, 0.16, 10, 1);
  // Top shoulder axle & bottom elbow clevis
  pushCylPart(buf, [-0.56, 0.66, 0], [0.56, 0.66, 0], 0.28, 0.28, 12, 3);
  pushCylPart(buf, [-0.54, -0.82, 0], [0.54, -0.82, 0], 0.24, 0.24, 12, 3);

  // Sculpted ceramic deltoid shoulder armor cap
  pushSpherePart(buf, 0, 0.62, 0, 0.76, 0.38, 0.70, 16, 10, 0);
  // Tapered ceramic outer humerus plate
  pushTaperedBoxPart(buf, [0, -0.64, -0.18], [0, 0.52, -0.26], 0.38, 0.28, 0.56, 0.36, 0, [1, 0, 0]);
  pushBoxPart(buf, 0, -0.02, 0.32, 0.38, 0.44, 0.20, 0, [0.06, 0, 0], 0.08);

  // Vivid safety-orange inner bicep hydraulic piston
  pushCylPart(buf, [0.34, -0.66, 0.22], [0.22, 0.52, 0.18], 0.115, 0.105, 10, 2);
  pushCylPart(buf, [0.30, -0.44, 0.21], [0.26, -0.08, 0.20], 0.14, 0.14, 10, 3);
  // Posterior orange tricep micro-rod
  pushCylPart(buf, [-0.26, -0.68, -0.32], [-0.18, 0.34, -0.30], 0.085, 0.08, 8, 2);

  return clampMeshToUnit(buf);
}

// role == 4: Forearm
function buildForearmMesh() {
  const buf = [];

  // Brushed titanium elbow & wrist collars
  pushCylPart(buf, [-0.58, 0.80, 0], [0.58, 0.80, 0], 0.28, 0.28, 12, 3);
  pushCylPart(buf, [0, -0.94, 0], [0, -0.74, 0], 0.44, 0.48, 14, 3);

  // Dark tapered ulna/radius double-rod endoskeleton frame
  pushCylPart(buf, [-0.18, -0.78, -0.06], [-0.22, 0.78, -0.08], 0.14, 0.18, 10, 1);
  pushCylPart(buf, [0.18, -0.78, 0.08], [0.22, 0.78, 0.08], 0.13, 0.16, 10, 1);

  // Sleek tapered ceramic outer forearm armor shell
  pushTaperedBoxPart(buf, [0, -0.70, 0.12], [0, 0.66, 0.16], 0.36, 0.28, 0.56, 0.42, 0, [1, 0, 0]);
  pushTaperedBoxPart(buf, [0, -0.62, -0.24], [0, 0.58, -0.28], 0.32, 0.20, 0.46, 0.26, 0, [1, 0, 0]);

  // Bold safety-orange inner piston rod
  pushCylPart(buf, [0.34, -0.46, -0.02], [0.38, 0.64, -0.02], 0.11, 0.095, 10, 2);
  pushCylPart(buf, [0.36, 0.12, -0.02], [0.38, 0.44, -0.02], 0.135, 0.135, 10, 3);

  return clampMeshToUnit(buf);
}

// role == 11: Skeletal Hand Palm (with metacarpal rib channels + angled thumb on +X)
function buildHandPalmMesh() {
  const buf = [];

  // Dark carbon palm core block
  pushBoxPart(buf, -0.10, 0.02, -0.06, 0.56, 0.64, 0.30, 1, [0, 0, 0], 0.08);
  // Brushed titanium wrist collar (top) & knuckle bar (bottom)
  pushCylPart(buf, [-0.56, 0.80, 0], [0.36, 0.80, 0], 0.24, 0.24, 10, 3);
  pushCylPart(buf, [-0.72, -0.78, 0], [0.54, -0.78, 0], 0.22, 0.22, 12, 3);

  // Ceramic dorsal metacarpal backplate with 4 visible rib channels
  for (let mi = 0; mi < 4; mi += 1) {
    const mx = -0.54 + mi * 0.29;
    pushBoxPart(buf, mx, -0.04, 0.24, 0.10, 0.58, 0.18, 0, [0.04, 0, 0], 0.04);
    // Dark recessed tendon groove between dorsal bones
    pushCylPart(buf, [mx, -0.68, -0.34], [mx, 0.62, -0.28], 0.055, 0.055, 6, 1);
  }
  // Upper dorsal ceramic cap joining the metacarpals
  pushBoxPart(buf, -0.10, 0.46, 0.22, 0.54, 0.16, 0.20, 0, [0, 0, 0], 0.05);

  // Safety-orange dorsal wrist hydraulic piston
  pushCylPart(buf, [-0.10, 0.10, 0.46], [-0.10, 0.82, 0.30], 0.095, 0.085, 8, 2);

  // Angled articulated mechanical thumb protruding off +X side
  pushCylPart(buf, [0.38, 0.34, 0.08], [0.68, 0.02, 0.22], 0.14, 0.12, 8, 1);
  pushCylPart(buf, [0.46, 0.42, 0.26], [0.74, 0.10, 0.36], 0.068, 0.058, 8, 2);
  pushSpherePart(buf, 0.68, 0.02, 0.22, 0.13, 0.13, 0.13, 8, 6, 3);
  pushTaperedBoxPart(buf, [0.68, 0.02, 0.22], [0.84, -0.34, 0.34], 0.12, 0.12, 0.10, 0.10, 0, [0, 0, 1]);
  pushSpherePart(buf, 0.84, -0.34, 0.34, 0.10, 0.10, 0.10, 8, 6, 1);
  pushTaperedBoxPart(buf, [0.84, -0.34, 0.34], [0.92, -0.66, 0.42], 0.095, 0.095, 0.075, 0.08, 0, [0, 0, 1]);

  return clampMeshToUnit(buf);
}

// role == 13: Articulated Fingers (4 distinct slender robotic fingers spanning X)
function buildFingersMesh() {
  const buf = [];

  // [xPos, totalLen, widthScale, curlZ] — index, middle, ring, pinky
  const specs = [
    [-0.64, 1.66, 0.15, 0.18],
    [-0.22, 1.88, 0.16, 0.22],
    [0.20, 1.72, 0.15, 0.20],
    [0.62, 1.38, 0.13, 0.16],
  ];

  for (let fi = 0; fi < specs.length; fi += 1) {
    const [fx, fLen, fw, curl] = specs[fi];
    const y0 = 0.88;
    const y1 = y0 - fLen * 0.40;
    const y2 = y1 - fLen * 0.34;
    const y3 = y2 - fLen * 0.26;
    const z0 = -0.10;
    const z1 = z0 + curl * 0.55;
    const z2 = z1 + curl * 1.15;
    const z3 = z2 + curl * 1.60;

    // Top titanium knuckle hinge
    pushSpherePart(buf, fx, y0, z0, fw * 1.05, fw * 0.85, fw * 1.05, 8, 6, 3);
    // Proximal ceramic phalanx
    pushTaperedBoxPart(buf, [fx, y0, z0], [fx, y1, z1], fw, fw * 1.15, fw * 0.90, fw * 1.02, 0, [1, 0, 0]);
    // Middle carbon joint knuckle
    pushSpherePart(buf, fx, y1, z1, fw * 0.88, fw * 0.72, fw * 0.88, 8, 6, fi === 1 || fi === 2 ? 2 : 1);
    // Middle ceramic phalanx
    pushTaperedBoxPart(buf, [fx, y1, z1], [fx, y2, z2], fw * 0.88, fw * 1.00, fw * 0.76, fw * 0.86, 0, [1, 0, 0]);
    // Distal carbon joint
    pushSpherePart(buf, fx, y2, z2, fw * 0.74, fw * 0.62, fw * 0.74, 8, 6, 1);
    // Tapered ceramic fingertip
    pushTaperedBoxPart(buf, [fx, y2, z2], [fx, y3, z3], fw * 0.74, fw * 0.84, fw * 0.56, fw * 0.62, 0, [1, 0, 0]);
  }

  return clampMeshToUnit(buf);
}

// role == 5: Thigh (ceramic anterior femoral shell + carbon rails + orange piston)
function buildThighMesh() {
  const buf = [];

  // Dark carbon posterior frame & dual hip-to-knee rails
  pushCylPart(buf, [-0.22, -0.90, -0.18], [-0.26, 0.86, -0.14], 0.16, 0.22, 10, 1);
  pushCylPart(buf, [0.22, -0.90, -0.18], [0.26, 0.86, -0.14], 0.16, 0.22, 10, 1);
  // Central dark femoral shaft
  pushCylPart(buf, [0, -0.86, 0.0], [0, 0.88, 0.0], 0.22, 0.30, 12, 1);

  // Titanium hip cap & knee hinge ring
  pushCylPart(buf, [-0.66, 0.74, 0], [0.66, 0.74, 0], 0.28, 0.28, 12, 3);
  pushCylPart(buf, [-0.58, -0.86, 0], [0.58, -0.86, 0], 0.26, 0.26, 12, 3);

  // Sculpted ceramic anterior femoral armor shell (upper & lower segmented plates)
  pushTaperedBoxPart(buf, [0, 0.06, 0.34], [0, 0.86, 0.26], 0.52, 0.32, 0.68, 0.42, 0, [1, 0, 0]);
  pushTaperedBoxPart(buf, [0, -0.74, 0.30], [0, 0.0, 0.36], 0.40, 0.28, 0.50, 0.34, 0, [1, 0, 0]);
  // Sculpted ceramic lateral armor wings
  for (const s of [-1, 1]) {
    pushBoxPart(buf, s * 0.52, 0.36, -0.02, 0.18, 0.46, 0.36, 0, [0, 0, s * 0.14], 0.06);
  }

  // Vivid safety-orange upper-thigh hydraulic actuator rod
  pushCylPart(buf, [0, -0.66, -0.42], [0, 0.66, -0.48], 0.135, 0.125, 10, 2);
  pushCylPart(buf, [0, -0.26, -0.44], [0, 0.22, -0.46], 0.17, 0.17, 10, 3);

  return clampMeshToUnit(buf);
}

// role == 6: Shin (angular ceramic shin blade + patella shield + orange calf piston + ankle rotor)
function buildShinMesh() {
  const buf = [];

  // Dark tapered tibia strut
  pushCylPart(buf, [0, -0.90, 0.04], [0, 0.86, 0.0], 0.20, 0.28, 12, 1);
  // Top knee clevis
  pushCylPart(buf, [-0.56, 0.84, 0], [0.56, 0.84, 0], 0.26, 0.26, 12, 3);

  // Rounded ceramic patella knee shield at top front
  pushSpherePart(buf, 0, 0.74, 0.48, 0.48, 0.30, 0.34, 14, 10, 0);
  // Angular sculpted ceramic shin blade sweeping sharply down +Z front
  pushTaperedBoxPart(buf, [0, -0.78, 0.32], [0, 0.56, 0.44], 0.30, 0.22, 0.52, 0.36, 0, [1, 0, 0]);
  pushBoxPart(buf, 0, -0.06, 0.60, 0.14, 0.64, 0.14, 0, [0.12, 0, 0], 0.04);

  // Vivid safety-orange calf hydraulic piston rod down -Z back
  pushCylPart(buf, [0, -0.76, -0.28], [0, 0.58, -0.56], 0.145, 0.125, 10, 2);
  pushCylPart(buf, [0, -0.10, -0.42], [0, 0.34, -0.51], 0.18, 0.18, 10, 3);

  // Flanking dark rear struts & brushed titanium lateral ankle rotor discs
  for (const s of [-1, 1]) {
    pushCylPart(buf, [s * 0.28, -0.78, -0.10], [s * 0.36, 0.68, -0.18], 0.085, 0.10, 8, 1);
    pushCylPart(buf, [s * 0.34, -0.76, 0.02], [s * 0.64, -0.76, 0.02], 0.24, 0.20, 12, 3);
    pushCylPart(buf, [s * 0.60, -0.76, 0.02], [s * 0.68, -0.76, 0.02], 0.12, 0.10, 10, 1);
  }

  return clampMeshToUnit(buf);
}

// role == 7: Skeletal Foot (ceramic heel & instep + split toe-bars + orange damper + sole)
function buildFootMesh() {
  const buf = [];

  // Dark rubber sole pad along bottom
  pushBoxPart(buf, 0, -0.78, 0.0, 0.72, 0.18, 0.90, 1, [0, 0, 0], 0.04);
  // Sculpted ceramic heel counter (-Z)
  pushBoxPart(buf, 0, -0.10, -0.60, 0.62, 0.54, 0.34, 0, [0.16, 0, 0], 0.10);
  // Sculpted ceramic instep bridge sloping forward
  pushTaperedBoxPart(buf, [0, -0.34, 0.52], [0, 0.58, -0.14], 0.56, 0.20, 0.48, 0.28, 0, [1, 0, 0]);

  // Split robotic toe-bars extending forward (+Z)
  for (const s of [-1, 1]) {
    pushBoxPart(buf, s * 0.38, -0.50, 0.68, 0.24, 0.16, 0.28, 0, [0.12, 0, 0], 0.05);
    pushBoxPart(buf, s * 0.38, -0.68, 0.74, 0.26, 0.12, 0.24, 1, [0, 0, 0], 0.03);
    // Safety-orange ankle damper links
    pushCylPart(buf, [s * 0.52, -0.36, -0.54], [s * 0.48, 0.66, -0.16], 0.09, 0.08, 8, 2);
  }
  // Center toe strut
  pushBoxPart(buf, 0, -0.56, 0.62, 0.10, 0.14, 0.34, 1, [0, 0, 0], 0.02);

  // Brushed titanium ankle clevis
  pushCylPart(buf, [-0.58, 0.58, -0.14], [0.58, 0.58, -0.14], 0.26, 0.26, 12, 3);

  return clampMeshToUnit(buf);
}

// ── World Prop & Environment Meshes ──────────────────────────────────────────

// Beveled unit box spanning [-1..1] on X, Y, Z with chamfered edges & corners
function buildBeveledBoxMesh() {
  const buf = [];
  const b = 0.085;
  const i = 1.0 - b;

  pushQuadOut(buf, [-i, -i, 1], [i, -i, 1], [i, i, 1], [-i, i, 1], 0, 0, 1, 1, 0);
  pushQuadOut(buf, [i, -i, -1], [-i, -i, -1], [-i, i, -1], [i, i, -1], 0, 0, 1, 1, 0);
  pushQuadOut(buf, [1, -i, i], [1, -i, -i], [1, i, -i], [1, i, i], 0, 0, 1, 1, 0);
  pushQuadOut(buf, [-1, -i, -i], [-1, -i, i], [-1, i, i], [-1, i, -i], 0, 0, 1, 1, 0);
  pushQuadOut(buf, [-i, 1, i], [i, 1, i], [i, 1, -i], [-i, 1, -i], 0, 0, 1, 1, 0);
  pushQuadOut(buf, [-i, -1, -i], [i, -1, -i], [i, -1, i], [-i, -1, i], 0, 0, 1, 1, 0);

  const signs = [-1, 1];
  for (const sx of signs) {
    for (const sy of signs) {
      pushQuadOut(buf, [sx * 1, sy * i, -i], [sx * 1, sy * i, i], [sx * i, sy * 1, i], [sx * i, sy * 1, -i], 0, 0, 1, 1, 1);
    }
  }
  for (const sx of signs) {
    for (const sz of signs) {
      pushQuadOut(buf, [sx * 1, -i, sz * i], [sx * 1, i, sz * i], [sx * i, i, sz * 1], [sx * i, -i, sz * 1], 0, 0, 1, 1, 1);
    }
  }
  for (const sy of signs) {
    for (const sz of signs) {
      pushQuadOut(buf, [-i, sy * 1, sz * i], [i, sy * 1, sz * i], [i, sy * i, sz * 1], [-i, sy * i, sz * 1], 0, 0, 1, 1, 1);
    }
  }
  for (const sx of signs) {
    for (const sy of signs) {
      for (const sz of signs) {
        pushTriOut(buf, [sx * 1, sy * i, sz * i], [sx * i, sy * 1, sz * i], [sx * i, sy * i, sz * 1], 1);
      }
    }
  }
  return new Float32Array(buf);
}

// Smooth UV sphere of unit radius 1.0
function buildSphereMesh(lonSegs = 28, latSegs = 18) {
  const buf = [];
  for (let lat = 0; lat < latSegs; lat += 1) {
    const v0 = lat / latSegs;
    const v1 = (lat + 1) / latSegs;
    const phi0 = v0 * Math.PI;
    const phi1 = v1 * Math.PI;
    const sp0 = Math.sin(phi0), cp0 = Math.cos(phi0);
    const sp1 = Math.sin(phi1), cp1 = Math.cos(phi1);

    for (let lon = 0; lon < lonSegs; lon += 1) {
      const u0 = lon / lonSegs;
      const u1 = (lon + 1) / lonSegs;
      const th0 = u0 * Math.PI * 2;
      const th1 = u1 * Math.PI * 2;

      const p00 = [sp0 * Math.cos(th0), cp0, sp0 * Math.sin(th0)];
      const p10 = [sp0 * Math.cos(th1), cp0, sp0 * Math.sin(th1)];
      const p11 = [sp1 * Math.cos(th1), cp1, sp1 * Math.sin(th1)];
      const p01 = [sp1 * Math.cos(th0), cp1, sp1 * Math.sin(th0)];

      if (lat > 0) {
        pushTriRaw(buf, p00, p10, p11, p00, p10, p11, [u0, v0], [u1, v0], [u1, v1], 0);
      }
      if (lat < latSegs - 1) {
        pushTriRaw(buf, p00, p11, p01, p00, p11, p01, [u0, v0], [u1, v1], [u0, v1], 0);
      }
    }
  }
  return new Float32Array(buf);
}

// Capsule spanning [-1..1] on Y, radius 1.0 on X/Z
function buildCapsuleMesh(lonSegs = 22, capRings = 6) {
  const buf = [];
  const cylH = 0.55;
  const capR = 1.0 - cylH;

  const rings = [];
  for (let i = 0; i <= capRings; i += 1) {
    const t = i / capRings;
    const phi = t * Math.PI * 0.5;
    rings.push({ y: cylH + Math.cos(phi) * capR, r: Math.sin(phi), ny: Math.cos(phi), nr: Math.sin(phi), v: t * 0.35, part: 1 });
  }
  rings.push({ y: cylH, r: 1.0, ny: 0.0, nr: 1.0, v: 0.35, part: 0 });
  rings.push({ y: -cylH, r: 1.0, ny: 0.0, nr: 1.0, v: 0.65, part: 0 });
  for (let i = 0; i <= capRings; i += 1) {
    const t = i / capRings;
    const phi = Math.PI * 0.5 + t * Math.PI * 0.5;
    rings.push({ y: -cylH + Math.cos(phi) * capR, r: Math.sin(phi), ny: Math.cos(phi), nr: Math.sin(phi), v: 0.65 + t * 0.35, part: 1 });
  }

  for (let ri = 0; ri < rings.length - 1; ri += 1) {
    const a = rings[ri];
    const b = rings[ri + 1];
    if (Math.abs(a.y - b.y) < 1e-5 && Math.abs(a.r - b.r) < 1e-5) continue;
    const part = a.part === 0 && b.part === 0 ? 0 : 1;
    for (let lon = 0; lon < lonSegs; lon += 1) {
      const u0 = lon / lonSegs;
      const u1 = (lon + 1) / lonSegs;
      const th0 = u0 * Math.PI * 2;
      const th1 = u1 * Math.PI * 2;
      const c0 = Math.cos(th0), s0 = Math.sin(th0);
      const c1 = Math.cos(th1), s1 = Math.sin(th1);

      const p00 = [a.r * c0, a.y, a.r * s0];
      const p10 = [a.r * c1, a.y, a.r * s1];
      const p11 = [b.r * c1, b.y, b.r * s1];
      const p01 = [b.r * c0, b.y, b.r * s0];

      const n00 = normVec3(a.nr * c0, a.ny, a.nr * s0);
      const n10 = normVec3(a.nr * c1, a.ny, a.nr * s1);
      const n11 = normVec3(b.nr * c1, b.ny, b.nr * s1);
      const n01 = normVec3(b.nr * c0, b.ny, b.nr * s0);

      pushTriRaw(buf, p00, p10, p11, n00, n10, n11, [u0, a.v], [u1, a.v], [u1, b.v], part);
      pushTriRaw(buf, p00, p11, p01, n00, n11, n01, [u0, a.v], [u1, b.v], [u0, b.v], part);
    }
  }
  return new Float32Array(buf);
}

// Sleek rotary servo actuator drum aligned along local Y axis (radius 1.0, half-length 1.0)
function buildServoDrumMesh(segs = 28) {
  const buf = [];

  const pushBand = (y0, y1, r0, r1, part) => {
    const dy = y1 - y0;
    const dr = r1 - r0;
    for (let i = 0; i < segs; i += 1) {
      const u0 = i / segs;
      const u1 = (i + 1) / segs;
      const a0 = u0 * Math.PI * 2;
      const a1 = u1 * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);

      const nLen = Math.hypot(dy, dr) || 1;
      const nr = dy / nLen;
      const ny = -dr / nLen;
      const n0 = normVec3(nr * c0, ny, nr * s0);
      const n1 = normVec3(nr * c1, ny, nr * s1);

      const p00 = [r0 * c0, y0, r0 * s0];
      const p10 = [r0 * c1, y0, r0 * s1];
      const p11 = [r1 * c1, y1, r1 * s1];
      const p01 = [r1 * c0, y1, r1 * s0];

      pushTriRaw(buf, p00, p11, p10, n0, n1, n1, [u0, 0], [u1, 1], [u1, 0], part);
      pushTriRaw(buf, p00, p01, p11, n0, n0, n1, [u0, 0], [u0, 1], [u1, 1], part);
    }
  };

  const pushCap = (y, rOuter, rInner, dirY, part) => {
    const n = [0, dirY, 0];
    for (let i = 0; i < segs; i += 1) {
      const u0 = i / segs;
      const u1 = (i + 1) / segs;
      const a0 = u0 * Math.PI * 2;
      const a1 = u1 * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const o0 = [rOuter * c0, y, rOuter * s0];
      const o1 = [rOuter * c1, y, rOuter * s1];
      const i0 = [rInner * c0, y, rInner * s0];
      const i1 = [rInner * c1, y, rInner * s1];
      if (rInner <= 1e-4) {
        if (dirY > 0) pushTriRaw(buf, [0, y, 0], o1, o0, n, n, n, [0.5, 0.5], [u1, 1], [u0, 1], part);
        else pushTriRaw(buf, [0, y, 0], o0, o1, n, n, n, [0.5, 0.5], [u0, 1], [u1, 1], part);
      } else if (dirY > 0) {
        pushTriRaw(buf, i0, o1, o0, n, n, n, [u0, 0], [u1, 1], [u0, 1], part);
        pushTriRaw(buf, i0, i1, o1, n, n, n, [u0, 0], [u1, 0], [u1, 1], part);
      } else {
        pushTriRaw(buf, i0, o0, o1, n, n, n, [u0, 0], [u0, 1], [u1, 1], part);
        pushTriRaw(buf, i0, o1, i1, n, n, n, [u0, 0], [u1, 1], [u1, 0], part);
      }
    }
  };

  pushBand(-1.0, -0.80, 0.82, 0.96, 1);
  pushBand(-0.80, -0.22, 0.96, 0.96, 0);
  pushBand(-0.22, -0.14, 0.96, 1.07, 2);
  pushBand(-0.14, 0.14, 1.07, 1.07, 2);
  pushBand(0.14, 0.22, 1.07, 0.96, 2);
  pushBand(0.22, 0.80, 0.96, 0.96, 0);
  pushBand(0.80, 1.0, 0.96, 0.82, 1);

  pushCap(1.0, 0.82, 0.36, 1, 1);
  pushCap(1.0, 0.36, 0.0, 1, 0);
  pushCap(-1.0, 0.82, 0.36, -1, 1);
  pushCap(-1.0, 0.36, 0.0, -1, 0);

  return new Float32Array(buf);
}

// Large 80m x 80m robotics lab floor mesh at y = 0
function buildFloorMesh() {
  const buf = [];
  const half = 40.0;
  const segs = 16;
  const step = (half * 2.0) / segs;
  for (let iz = 0; iz < segs; iz += 1) {
    for (let ix = 0; ix < segs; ix += 1) {
      const x0 = -half + ix * step;
      const x1 = x0 + step;
      const z0 = -half + iz * step;
      const z1 = z0 + step;
      const n = [0, 1, 0];
      pushTriRaw(buf, [x0, 0, z1], [x1, 0, z1], [x1, 0, z0], n, n, n, [x0, z1], [x1, z1], [x1, z0], 0);
      pushTriRaw(buf, [x0, 0, z1], [x1, 0, z0], [x0, 0, z0], n, n, n, [x0, z1], [x1, z0], [x0, z0], 0);
    }
  }
  return new Float32Array(buf);
}

function buildRoleMesh(role) {
  if (role === 0) return buildPelvisMesh();
  if (role === 1) return buildTorsoMesh();
  if (role === 2) return buildSkullMesh();
  if (role === 3) return buildUpperArmMesh();
  if (role === 4) return buildForearmMesh();
  if (role === 5) return buildThighMesh();
  if (role === 6) return buildShinMesh();
  if (role === 7) return buildFootMesh();
  if (role === 11) return buildHandPalmMesh();
  if (role === 12) return buildActuatorMesh();
  if (role === 13) return buildFingersMesh();
  return buildBeveledBoxMesh();
}

// ── Shared WGSL Uniform Struct & Lighting Helpers ─────────────────────────────

const COMMON_WGSL = /* wgsl */ `
struct LabUniforms {
  viewProj : mat4x4<f32>,
  invViewProj : mat4x4<f32>,
  camTime : vec4<f32>,
  sceneInfo : vec4<f32>,
};

fn studioSkyColor(rdRaw : vec3<f32>) -> vec3<f32> {
  let rd = normalize(rdRaw);
  let y = rd.y;
  let horizon = vec3<f32>(0.165, 0.215, 0.275);
  let midSky = vec3<f32>(0.095, 0.132, 0.185);
  let zenith = vec3<f32>(0.052, 0.075, 0.112);
  let nadir = vec3<f32>(0.068, 0.088, 0.118);

  var col = mix(horizon, midSky, smoothstep(0.0, 0.28, max(y, 0.0)));
  col = mix(col, zenith, smoothstep(0.22, 0.85, max(y, 0.0)));
  col = mix(col, nadir, smoothstep(0.0, -0.35, min(y, 0.0)));

  let hazeBand = exp(-abs(y - 0.02) * 9.0);
  col += vec3<f32>(0.055, 0.082, 0.112) * hazeBand;

  if (y > 0.06) {
    let pTop = rd.xz / max(y, 0.06);
    let sb1 = smoothstep(2.15, 1.55, abs(pTop.x - 0.55)) * smoothstep(0.85, 0.42, abs(pTop.y - 0.45));
    let sb2 = smoothstep(2.40, 1.75, abs(pTop.x + 1.15)) * smoothstep(0.65, 0.30, abs(pTop.y + 0.85));
    let sb3 = smoothstep(1.60, 1.05, abs(pTop.x + 0.25)) * smoothstep(0.55, 0.22, abs(pTop.y - 1.95));
    let topFade = smoothstep(0.08, 0.45, y);
    col += vec3<f32>(0.36, 0.43, 0.51) * sb1 * topFade * 0.44;
    col += vec3<f32>(0.22, 0.33, 0.44) * sb2 * topFade * 0.30;
    col += vec3<f32>(0.40, 0.31, 0.22) * sb3 * topFade * 0.22;
  }

  return col;
}

fn qRotate(q : vec4<f32>, v : vec3<f32>) -> vec3<f32> {
  let u = q.xyz;
  let s = q.w;
  let t = 2.0 * cross(u, v);
  return v + s * t + cross(u, t);
}

fn safeNorm(v : vec3<f32>, fallback : vec3<f32>) -> vec3<f32> {
  let l2 = dot(v, v);
  if (l2 < 1e-8) {
    return fallback;
  }
  return v * inverseSqrt(l2);
}

fn studioShade(
  baseCol : vec3<f32>,
  metallic : f32,
  roughness : f32,
  nRaw : vec3<f32>,
  vRaw : vec3<f32>,
  ao : f32,
) -> vec3<f32> {
  let n = safeNorm(nRaw, vec3<f32>(0.0, 1.0, 0.0));
  let v = safeNorm(vRaw, vec3<f32>(0.0, 0.0, 1.0));
  let ndotv = clamp(dot(n, v), 0.001, 1.0);
  let r = reflect(-v, n);

  let lKey = normalize(vec3<f32>(0.52, 0.78, 0.36));
  let lFill = normalize(vec3<f32>(-0.70, 0.36, 0.62));
  let lRim = normalize(vec3<f32>(-0.42, 0.46, -0.78));

  let keyCol = vec3<f32>(1.20, 1.15, 1.08);
  let fillCol = vec3<f32>(0.46, 0.58, 0.74);
  let rimCol = vec3<f32>(0.42, 0.78, 0.96);

  let diffScale = 1.0 - metallic * 0.78;
  let dKey = max(dot(n, lKey), 0.0);
  let dFill = max(dot(n, lFill), 0.0);
  let dRim = max(dot(n, lRim), 0.0) * 0.36;

  let skyAmb = mix(vec3<f32>(0.10, 0.13, 0.17), vec3<f32>(0.26, 0.33, 0.42), n.y * 0.5 + 0.5);
  var col = baseCol * (skyAmb * 0.94 + (keyCol * dKey * 0.96 + fillCol * dFill * 0.64 + rimCol * dRim) * diffScale) * ao;

  let rClamp = clamp(roughness, 0.06, 0.95);
  let powTight = mix(140.0, 12.0, rClamp * rClamp);
  let powBroad = mix(28.0, 5.0, rClamp);
  let f0 = mix(vec3<f32>(0.048, 0.050, 0.056), baseCol, metallic);
  let fres = f0 + (vec3<f32>(1.0) - f0) * pow(1.0 - ndotv, 5.0);

  let hKey = safeNorm(lKey + v, n);
  let hFill = safeNorm(lFill + v, n);
  let specKey = pow(max(dot(n, hKey), 0.0), powTight) * 1.18 + pow(max(dot(n, hKey), 0.0), powBroad) * 0.20;
  let specFill = pow(max(dot(n, hFill), 0.0), powBroad) * 0.34;
  col += (keyCol * specKey + fillCol * specFill) * fres * mix(0.72, 1.38, metallic) * ao;

  let envCol = studioSkyColor(r);
  let envWeight = mix(0.20, 0.88, metallic) * (1.0 - rClamp * 0.70);
  col += envCol * fres * envWeight * ao;

  let rimEdge = pow(1.0 - ndotv, 3.2) * smoothstep(-0.3, 0.7, n.y + 0.25);
  col += vec3<f32>(0.24, 0.44, 0.60) * rimEdge * mix(0.16, 0.52, metallic);

  return col;
}

fn toneMapLab(c : vec3<f32>) -> vec3<f32> {
  let x = max(c, vec3<f32>(0.0));
  let mapped = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  return clamp(mapped, vec3<f32>(0.0), vec3<f32>(1.0));
}
`;

// ── Pass 1: Studio Robotics Bay Sky Backdrop ──────────────────────────────────

const SKY_WGSL = /* wgsl */ `
${COMMON_WGSL}

@group(0) @binding(0) var<uniform> lab : LabUniforms;

struct SkyOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) ndc : vec2<f32>,
};

@vertex
fn vs_sky(@builtin(vertex_index) vid : u32) -> SkyOut {
  var corners = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let p = corners[vid];
  var outV : SkyOut;
  outV.clipPos = vec4<f32>(p, 0.9999, 1.0);
  outV.ndc = p;
  return outV;
}

@fragment
fn fs_sky(inV : SkyOut) -> @location(0) vec4<f32> {
  let farW = lab.invViewProj * vec4<f32>(inV.ndc, 1.0, 1.0);
  let farPos = farW.xyz / max(farW.w, 1e-5);
  let rd = safeNorm(farPos - lab.camTime.xyz, vec3<f32>(0.0, 0.0, 1.0));
  var col = studioSkyColor(rd);

  let wallFade = exp(-abs(rd.y - 0.015) * 14.0);
  let az = atan2(rd.x, rd.z);
  let rib = smoothstep(0.92, 0.99, cos(az * 16.0));
  col += vec3<f32>(0.04, 0.07, 0.10) * rib * wallFade;

  return vec4<f32>(toneMapLab(col), 1.0);
}
`;

// ── Pass 2: Metric Engineering Floor with Contact Shadows & Foot Rings ────────

const FLOOR_WGSL = /* wgsl */ `
${COMMON_WGSL}

@group(0) @binding(0) var<uniform> lab : LabUniforms;
@group(0) @binding(1) var<storage, read> bodies : array<f32>;

struct FloorVertIn {
  @location(0) pos : vec3<f32>,
  @location(1) norm : vec3<f32>,
  @location(2) uv : vec2<f32>,
  @location(3) part : f32,
};

struct FloorOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
};

@vertex
fn vs_floor(v : FloorVertIn) -> FloorOut {
  var outV : FloorOut;
  outV.worldPos = v.pos;
  outV.clipPos = lab.viewProj * vec4<f32>(v.pos, 1.0);
  return outV;
}

@fragment
fn fs_floor(inV : FloorOut) -> @location(0) vec4<f32> {
  let wp = inV.worldPos;
  let camPos = lab.camTime.xyz;
  let time = lab.camTime.w;
  let dist = length(wp.xz);
  let vDir = safeNorm(camPos - wp, vec3<f32>(0.0, 1.0, 0.0));

  let tileChecker = (floor(wp.x) + floor(wp.z)) - 2.0 * floor((floor(wp.x) + floor(wp.z)) * 0.5);
  var baseCol = mix(vec3<f32>(0.092, 0.114, 0.142), vec3<f32>(0.104, 0.128, 0.158), tileChecker);

  let centerGlow = exp(-dist * dist * 0.032);
  baseCol += vec3<f32>(0.032, 0.044, 0.058) * centerGlow;

  let dMinor = abs(fract(wp.xz * 4.0 - 0.5) - 0.5) / max(fwidth(wp.xz * 4.0), vec2<f32>(0.0005));
  let minorLine = (1.0 - smoothstep(0.35, 1.35, min(dMinor.x, dMinor.y))) * smoothstep(22.0, 4.0, dist);
  let dMajor = abs(fract(wp.xz - 0.5) - 0.5) / max(fwidth(wp.xz), vec2<f32>(0.0005));
  let majorLine = (1.0 - smoothstep(0.35, 1.45, min(dMajor.x, dMajor.y))) * smoothstep(38.0, 6.0, dist);

  baseCol = mix(baseCol, vec3<f32>(0.165, 0.210, 0.265), minorLine * 0.34);
  baseCol = mix(baseCol, vec3<f32>(0.245, 0.340, 0.435), majorLine * 0.58);

  let axisWidth = max(fwidth(dist) * 1.4, 0.012);
  let xAxisMask = (1.0 - smoothstep(0.0, axisWidth, abs(wp.z))) * smoothstep(7.5, 0.2, abs(wp.x)) * step(-0.05, wp.x);
  let zAxisMask = (1.0 - smoothstep(0.0, axisWidth, abs(wp.x))) * smoothstep(7.5, 0.2, abs(wp.z)) * step(-0.05, wp.z);
  baseCol = mix(baseCol, vec3<f32>(0.78, 0.36, 0.30), xAxisMask * 0.52);
  baseCol = mix(baseCol, vec3<f32>(0.26, 0.72, 0.88), zAxisMask * 0.52);

  let fwR = max(fwidth(dist), 0.004);
  let ring1 = 1.0 - smoothstep(0.0, fwR * 1.8 + 0.014, abs(dist - 1.4));
  let ring2 = 1.0 - smoothstep(0.0, fwR * 1.8 + 0.016, abs(dist - 3.0));
  let ring3 = 1.0 - smoothstep(0.0, fwR * 1.8 + 0.020, abs(dist - 5.5));
  let ring4 = 1.0 - smoothstep(0.0, fwR * 2.0 + 0.022, abs(dist - 8.5));
  let ringSum = max(max(ring1 * 0.75, ring2 * 0.55), max(ring3 * 0.40, ring4 * 0.28));

  let ang = atan2(wp.z, wp.x);
  let tickPhase = abs(fract(ang * (24.0 / 6.2831853) - 0.5) - 0.5);
  let tickMask = (1.0 - smoothstep(0.02, 0.07, tickPhase)) *
    (smoothstep(0.11, 0.0, abs(dist - 1.4)) * 0.55 + smoothstep(0.13, 0.0, abs(dist - 3.0)) * 0.35);

  baseCol += vec3<f32>(0.18, 0.52, 0.68) * (ringSum * 0.58 + tickMask * 0.32);

  let bCount = u32(clamp(lab.sceneInfo.y, 0.0, 128.0));
  var shadowFactor = 1.0;
  var footGlow = vec3<f32>(0.0);

  for (var bi : u32 = 0u; bi < bCount; bi = bi + 1u) {
    let baseIdx = bi * 16u;
    let bp = vec3<f32>(bodies[baseIdx + 0u], bodies[baseIdx + 1u], bodies[baseIdx + 2u]);
    let hx = bodies[baseIdx + 7u];
    let hy = bodies[baseIdx + 8u];
    let hz = bodies[baseIdx + 9u];
    let role = bodies[baseIdx + 11u];
    let contact = bodies[baseIdx + 13u];
    let highlight = bodies[baseIdx + 14u];
    let entId = bodies[baseIdx + 15u];

    let heightAbove = max(bp.y - hy * 0.65, 0.0);
    let sx = wp.x - (bp.x - heightAbove * 0.24);
    let sz = wp.z - (bp.z - heightAbove * 0.16);
    let radX = max(hx, 0.06) + heightAbove * 0.32 + 0.08;
    let radZ = max(hz, 0.06) + heightAbove * 0.32 + 0.08;
    let nd2 = (sx * sx) / (radX * radX) + (sz * sz) / (radZ * radZ);
    let heightFade = exp(-heightAbove * 0.95);
    let sh = (1.0 - smoothstep(0.15, 1.35, nd2)) * heightFade * 0.48;
    shadowFactor *= (1.0 - sh);

    if (role > 6.5 && role < 7.5 && contact > 0.5) {
      let fx = wp.x - bp.x;
      let fz = wp.z - bp.z;
      let fd = sqrt(fx * fx + fz * fz);
      let pulse = 0.85 + 0.15 * sin(time * 5.0 + entId);
      let ringR = max(max(hx, hz) * 1.45, 0.16);
      let rDiff = (fd - ringR) * 32.0;
      let ringEdge = exp(-(rDiff * rDiff));
      let ringFill = (1.0 - smoothstep(0.0, ringR, fd)) * 0.24;
      footGlow += vec3<f32>(0.16, 0.88, 1.0) * (ringEdge * 0.95 + ringFill) * pulse;
    } else if (highlight > 0.5 && bp.y < 1.8) {
      let fx = wp.x - bp.x;
      let fz = wp.z - bp.z;
      let fd = sqrt(fx * fx + fz * fz);
      let ringR = max(max(hx, hz) * 1.35, 0.22);
      let rDiff = (fd - ringR) * 20.0;
      let ringEdge = exp(-(rDiff * rDiff));
      footGlow += vec3<f32>(0.22, 0.85, 1.0) * ringEdge * 0.55;
    }
  }

  let refl = reflect(-vDir, vec3<f32>(0.0, 1.0, 0.0));
  let envRefl = studioSkyColor(refl);
  let fres = 0.04 + 0.44 * pow(max(1.0 - clamp(vDir.y, 0.001, 1.0), 0.0), 4.0);
  let specKey = pow(max(dot(refl, normalize(vec3<f32>(0.52, 0.78, 0.36))), 0.0), 48.0) * 0.22;

  var col = baseCol * shadowFactor + envRefl * fres * (0.48 + 0.52 * shadowFactor) + vec3<f32>(0.78, 0.86, 0.96) * specKey * shadowFactor;
  col += footGlow;

  let camDist = length(camPos - wp);
  let fogArg = camDist * 0.029;
  let fog = 1.0 - exp(-(fogArg * fogArg));
  let fogCol = studioSkyColor(safeNorm(wp - camPos, vec3<f32>(0.0, 0.0, 1.0)));
  col = mix(col, fogCol, clamp(fog, 0.0, 1.0));

  return vec4<f32>(toneMapLab(col), 1.0);
}
`;

// ── Pass 3: Instanced Skeletal Android Roles & World Props ───────────────────

const BODY_WGSL = /* wgsl */ `
${COMMON_WGSL}

struct ShapeInfo {
  matchMode : f32,
  matchVal : f32,
  pad0 : f32,
  pad1 : f32,
};

@group(0) @binding(0) var<uniform> lab : LabUniforms;
@group(0) @binding(1) var<storage, read> bodies : array<f32>;
@group(1) @binding(0) var<uniform> shapeInfo : ShapeInfo;

struct BodyVertIn {
  @location(0) pos : vec3<f32>,
  @location(1) norm : vec3<f32>,
  @location(2) uv : vec2<f32>,
  @location(3) part : f32,
};

struct BodyOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
  @location(1) worldNorm : vec3<f32>,
  @location(2) localPos : vec3<f32>,
  @location(3) localNorm : vec3<f32>,
  @location(4) uv : vec2<f32>,
  @location(5) @interpolate(flat) role : f32,
  @location(6) @interpolate(flat) flags0 : vec4<f32>,
};

@vertex
fn vs_body(v : BodyVertIn, @builtin(instance_index) iid : u32) -> BodyOut {
  let bIdx = iid * 16u;
  let posW = vec3<f32>(bodies[bIdx + 0u], bodies[bIdx + 1u], bodies[bIdx + 2u]);
  let quat = vec4<f32>(bodies[bIdx + 3u], bodies[bIdx + 4u], bodies[bIdx + 5u], bodies[bIdx + 6u]);
  let he = max(vec3<f32>(bodies[bIdx + 7u], bodies[bIdx + 8u], bodies[bIdx + 9u]), vec3<f32>(0.002));
  let shapeKind = bodies[bIdx + 10u];
  let role = bodies[bIdx + 11u];
  let contactFlag = bodies[bIdx + 13u];
  let highlightFlag = bodies[bIdx + 14u];
  let entId = bodies[bIdx + 15u];

  let isRoleMode = shapeInfo.matchMode < 0.5;
  let roleOk = abs(role - shapeInfo.matchVal) < 0.35;
  let isPropRole = (role >= 7.5) && (role <= 10.5);
  let propOk = isPropRole && (abs(shapeKind - shapeInfo.matchVal) < 0.35);
  let drawInst = select(propOk, roleOk, isRoleMode);

  var outV : BodyOut;
  if (!drawInst) {
    outV.clipPos = vec4<f32>(0.0, 0.0, -2.0, 1.0);
    outV.worldPos = vec3<f32>(0.0);
    outV.worldNorm = vec3<f32>(0.0, 1.0, 0.0);
    outV.localPos = vec3<f32>(0.0);
    outV.localNorm = vec3<f32>(0.0, 1.0, 0.0);
    outV.uv = vec2<f32>(0.0);
    outV.role = 0.0;
    outV.flags0 = vec4<f32>(0.0);
    return outV;
  }

  let qLen = length(quat);
  let qNorm = select(vec4<f32>(0.0, 0.0, 0.0, 1.0), quat / qLen, qLen > 1e-5);

  let scaledPos = v.pos * he;
  let wp = posW + qRotate(qNorm, scaledPos);
  let scaledNorm = v.norm / he;
  let wn = safeNorm(qRotate(qNorm, scaledNorm), vec3<f32>(0.0, 1.0, 0.0));

  outV.clipPos = lab.viewProj * vec4<f32>(wp, 1.0);
  outV.worldPos = wp;
  outV.worldNorm = wn;
  outV.localPos = v.pos;
  outV.localNorm = v.norm;
  outV.uv = v.uv;
  outV.role = role;
  outV.flags0 = vec4<f32>(contactFlag, highlightFlag, entId, v.part);
  return outV;
}

@fragment
fn fs_body(inV : BodyOut) -> @location(0) vec4<f32> {
  let wp = inV.worldPos;
  let wn = safeNorm(inV.worldNorm, vec3<f32>(0.0, 1.0, 0.0));
  let lp = inV.localPos;
  let ln = inV.localNorm;
  let camPos = lab.camTime.xyz;
  let time = lab.camTime.w;
  let vDir = safeNorm(camPos - wp, vec3<f32>(0.0, 0.0, 1.0));

  let role = i32(round(inV.role));
  let contactFlag = inV.flags0.x;
  let highlightFlag = inV.flags0.y;
  let entId = inV.flags0.z;
  let matPart = inV.flags0.w;
  let selId = lab.sceneInfo.x;
  let isSelected = (highlightFlag > 0.5) || (selId >= -0.2 && abs(entId - selId) < 0.45);

  var albedo = vec3<f32>(0.86, 0.85, 0.82);
  var metallic = 0.12;
  var roughness = 0.28;
  var emissive = vec3<f32>(0.0);
  var ao = 1.0;

  let grain = sin(lp.y * 46.0 + lp.x * 13.0) * 0.008 + sin(lp.z * 41.0 + lp.x * 9.0) * 0.006;

  if (role == 8) {
    // Static platform: industrial concrete/steel deck + yellow/black diagonal hazard edging
    let isTop = ln.y > 0.65;
    let isSide = abs(ln.y) < 0.45;
    if (isTop) {
      let deckGrain = sin(wp.x * 9.0) * sin(wp.z * 9.0) * 0.015 + sin(wp.x * 23.0 + wp.z * 19.0) * 0.01;
      let panel = (1.0 - smoothstep(0.03, 0.08, abs(fract(wp.x * 0.8) - 0.5))) +
                  (1.0 - smoothstep(0.03, 0.08, abs(fract(wp.z * 0.8) - 0.5)));
      albedo = vec3<f32>(0.22, 0.25, 0.29) + deckGrain;
      albedo = mix(albedo, vec3<f32>(0.14, 0.16, 0.19), clamp(panel, 0.0, 1.0) * 0.55);
      let edgeRim = step(0.86, max(abs(lp.x), abs(lp.z)));
      albedo = mix(albedo, vec3<f32>(0.34, 0.38, 0.43), edgeRim * 0.5);
      metallic = 0.28;
      roughness = 0.64;
    } else if (isSide) {
      let diag = fract((wp.x + wp.z) * 2.6 + wp.y * 2.6);
      let stripe = step(0.5, diag);
      albedo = mix(vec3<f32>(0.09, 0.10, 0.12), vec3<f32>(0.92, 0.68, 0.10), stripe);
      metallic = 0.16;
      roughness = 0.58;
    } else {
      albedo = vec3<f32>(0.16, 0.18, 0.21);
      metallic = 0.20;
      roughness = 0.72;
    }
    ao = 1.0 - matPart * 0.06;
  } else if (role == 9) {
    // Dynamic crate: industrial matte-orange cargo cube + dark steel corner frame & recessed panels
    let ax = abs(lp.x);
    let ay = abs(lp.y);
    let az = abs(lp.z);
    let frameMask = step(0.76, max(min(ax, ay), max(min(ay, az), min(ax, az))));
    let p2 = select(select(lp.yz, lp.xz, abs(ln.y) > 0.6), lp.xy, abs(ln.z) > 0.6);
    let diagBrace = smoothstep(0.11, 0.05, abs(abs(p2.x) - abs(p2.y))) * (1.0 - frameMask);
    let innerRecess = 1.0 - frameMask;
    albedo = mix(vec3<f32>(0.86, 0.41, 0.12), vec3<f32>(0.16, 0.19, 0.22), max(frameMask, diagBrace * 0.72));
    let stencil = smoothstep(0.32, 0.28, abs(p2.x)) * smoothstep(0.08, 0.04, abs(p2.y - 0.35)) * innerRecess;
    albedo = mix(albedo, vec3<f32>(0.12, 0.14, 0.16), stencil * 0.85);
    metallic = mix(0.14, 0.78, frameMask);
    roughness = mix(0.62, 0.34, frameMask);
    ao = (1.0 - innerRecess * 0.08) * (1.0 - matPart * 0.06);
  } else if (role == 10) {
    // Dynamic ball: brushed teal/alloy sphere featuring machined equatorial seam
    albedo = vec3<f32>(0.14, 0.62, 0.68) + grain;
    metallic = 0.86;
    roughness = 0.20;
    let eqBand = smoothstep(0.08, 0.02, abs(lp.y));
    let merBand = smoothstep(0.05, 0.015, abs(lp.x)) * step(0.1, abs(lp.y));
    albedo = mix(albedo, vec3<f32>(0.09, 0.12, 0.16), max(eqBand * 0.85, merBand * 0.55));
    metallic = mix(metallic, 0.92, eqBand);
    roughness = mix(roughness, 0.14, eqBand);
    emissive += vec3<f32>(0.14, 0.82, 0.92) * smoothstep(0.03, 0.0, abs(lp.y)) * 0.45;
  } else {
    // Cybernetic Skeletal Android 5-material palette
    if (matPart < 0.5) {
      // part 0: Ceramic bone-white satin armor plates
      albedo = vec3<f32>(0.86, 0.85, 0.82) + grain * 0.6;
      metallic = 0.12;
      roughness = 0.28;
      // Subtle molded panel seam darkening for ceramic depth
      let microAO = 0.96 + 0.04 * clamp(wn.y, -1.0, 1.0);
      ao = microAO;
    } else if (matPart < 1.5) {
      // part 1: Matte carbon / gunmetal endoskeleton
      albedo = vec3<f32>(0.11, 0.13, 0.16) + grain * 0.8;
      metallic = 0.78;
      roughness = 0.40;
      ao = 0.94;
    } else if (matPart < 2.5) {
      // part 2: Safety-orange hydraulic pistons & inner ribs
      albedo = vec3<f32>(0.95, 0.38, 0.06) + grain * 0.4;
      metallic = 0.28;
      roughness = 0.30;
      emissive = vec3<f32>(0.12, 0.035, 0.004);
      ao = 1.0;
    } else if (matPart < 3.5) {
      // part 3: Brushed titanium / chrome trim
      albedo = vec3<f32>(0.58, 0.62, 0.67) + grain * 1.1;
      metallic = 0.90;
      roughness = 0.22;
      ao = 1.0;
    } else {
      // part 4: Deep matte cavity / eye socket / nasal & mouth interior
      albedo = vec3<f32>(0.025, 0.032, 0.042);
      metallic = 0.25;
      roughness = 0.72;
      ao = 0.85;
      // Faint cyan optical LiDAR glint deep inside skull eye sockets
      if (role == 2 && lp.z > 0.48 && abs(lp.y - 0.05) < 0.16 && abs(lp.x) > 0.12) {
        let eyeL = length(vec2<f32>(lp.x + 0.29, lp.y - 0.05));
        let eyeR = length(vec2<f32>(lp.x - 0.29, lp.y - 0.05));
        let eyeD = min(eyeL, eyeR);
        let pinGlint = exp(-(eyeD * eyeD) * 260.0);
        let irisRing = exp(-((eyeD - 0.075) * (eyeD - 0.075)) * 1800.0);
        let pulse = 0.82 + 0.18 * sin(time * 3.2);
        emissive += vec3<f32>(0.14, 0.88, 1.0) * (pinGlint * 1.35 + irisRing * 0.55) * pulse;
      }
    }

    // Foot (role 7): crisp subtle cyan contact LED strip along sole perimeter
    if (role == 7) {
      let ledBand = smoothstep(0.16, 0.04, abs(lp.y + 0.64)) * step(0.32, max(abs(ln.x), abs(ln.z)));
      if (contactFlag > 0.5) {
        emissive += vec3<f32>(0.16, 0.92, 1.0) * ledBand * 1.25;
      } else {
        emissive += vec3<f32>(0.06, 0.22, 0.30) * ledBand * 0.25;
      }
    }
  }

  var col = studioShade(albedo, metallic, roughness, wn, vDir, ao) + emissive;

  // Crisp cyan selection / hover highlight rim
  if (isSelected) {
    let ndotv = clamp(dot(wn, vDir), 0.0, 1.0);
    let rim = pow(max(1.0 - ndotv, 0.0), 2.2);
    let pulse = 0.85 + 0.15 * sin(time * 7.0);
    col += vec3<f32>(0.18, 0.92, 1.0) * (rim * 0.95 + 0.14) * pulse;
  }

  let camDist = length(camPos - wp);
  let fogArg = camDist * 0.029;
  let fog = 1.0 - exp(-(fogArg * fogArg));
  let fogCol = studioSkyColor(safeNorm(wp - camPos, vec3<f32>(0.0, 0.0, 1.0)));
  col = mix(col, fogCol, clamp(fog, 0.0, 1.0));

  return vec4<f32>(toneMapLab(col), 1.0);
}
`;

// ── Pass 4: Instanced Rotary Servo Actuator Drums ─────────────────────────────

const JOINT_WGSL = /* wgsl */ `
${COMMON_WGSL}

@group(0) @binding(0) var<uniform> lab : LabUniforms;
@group(0) @binding(1) var<storage, read> joints : array<f32>;

struct JointVertIn {
  @location(0) pos : vec3<f32>,
  @location(1) norm : vec3<f32>,
  @location(2) uv : vec2<f32>,
  @location(3) part : f32,
};

struct JointOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
  @location(1) worldNorm : vec3<f32>,
  @location(2) @interpolate(flat) info : vec3<f32>,
};

@vertex
fn vs_joint(v : JointVertIn, @builtin(instance_index) iid : u32) -> JointOut {
  let jIdx = iid * 12u;
  let anchor = vec3<f32>(joints[jIdx + 0u], joints[jIdx + 1u], joints[jIdx + 2u]);
  let axisRaw = vec3<f32>(joints[jIdx + 3u], joints[jIdx + 4u], joints[jIdx + 5u]);
  let torqueNorm = clamp(joints[jIdx + 8u], 0.0, 1.0);
  let enabledFlag = joints[jIdx + 9u];

  let yAxis = safeNorm(axisRaw, vec3<f32>(1.0, 0.0, 0.0));
  let refUp = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(yAxis.y) > 0.90);
  let xAxis = safeNorm(cross(refUp, yAxis), vec3<f32>(1.0, 0.0, 0.0));
  let zAxis = cross(yAxis, xAxis);

  let drumRadius = 0.036;
  let drumHalfLen = 0.042;
  let localScaled = vec3<f32>(v.pos.x * drumRadius, v.pos.y * drumHalfLen, v.pos.z * drumRadius);
  let wp = anchor + xAxis * localScaled.x + yAxis * localScaled.y + zAxis * localScaled.z;

  let nLocal = vec3<f32>(v.norm.x / drumRadius, v.norm.y / drumHalfLen, v.norm.z / drumRadius);
  let wn = safeNorm(xAxis * nLocal.x + yAxis * nLocal.y + zAxis * nLocal.z, yAxis);

  var outV : JointOut;
  outV.clipPos = lab.viewProj * vec4<f32>(wp, 1.0);
  outV.worldPos = wp;
  outV.worldNorm = wn;
  outV.info = vec3<f32>(v.part, torqueNorm, enabledFlag);
  return outV;
}

@fragment
fn fs_joint(inV : JointOut) -> @location(0) vec4<f32> {
  let wp = inV.worldPos;
  let wn = safeNorm(inV.worldNorm, vec3<f32>(0.0, 1.0, 0.0));
  let vDir = safeNorm(lab.camTime.xyz - wp, vec3<f32>(0.0, 0.0, 1.0));
  let part = inV.info.x;
  let torqueNorm = inV.info.y;
  let enabledFlag = inV.info.z;

  var albedo = vec3<f32>(0.11, 0.13, 0.16);
  var metallic = 0.84;
  var roughness = 0.30;
  var emissive = vec3<f32>(0.0);

  if (part > 0.5 && part < 1.5) {
    // Brushed titanium end-caps
    albedo = vec3<f32>(0.58, 0.62, 0.67);
    metallic = 0.90;
    roughness = 0.22;
  } else if (part >= 1.5) {
    // Subtle safety-orange-to-cyan torque ring
    if (enabledFlag < 0.5) {
      albedo = vec3<f32>(0.22, 0.24, 0.27);
      metallic = 0.35;
      roughness = 0.65;
    } else {
      let cOrange = vec3<f32>(0.95, 0.38, 0.06);
      let cCyan = vec3<f32>(0.16, 0.86, 1.0);
      let ringCol = mix(cOrange, cCyan, smoothstep(0.15, 0.85, torqueNorm));
      albedo = ringCol * 0.65;
      metallic = 0.28;
      roughness = 0.26;
      emissive = ringCol * (0.48 + torqueNorm * 0.68);
    }
  } else if (enabledFlag < 0.5) {
    albedo *= 0.72;
    roughness = 0.48;
  }

  var col = studioShade(albedo, metallic, roughness, wn, vDir, 1.0) + emissive;
  return vec4<f32>(toneMapLab(col), 1.0);
}
`;

// ── Pass 5: Head LiDAR Laser Fan Beams & Impact Dots (Additive) ───────────────

const LIDAR_WGSL = /* wgsl */ `
${COMMON_WGSL}

@group(0) @binding(0) var<uniform> lab : LabUniforms;
@group(0) @binding(1) var<storage, read> sensors : array<f32>;

struct LidarOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) uv : vec2<f32>,
  @location(1) @interpolate(flat) modeKind : f32,
  @location(2) @interpolate(flat) alphaBase : f32,
};

@vertex
fn vs_lidar(@builtin(vertex_index) vid : u32, @builtin(instance_index) iid : u32) -> LidarOut {
  let sIdx = iid * 12u;
  let kind = sensors[sIdx + 0u];
  var outV : LidarOut;
  if (abs(kind - 1.0) > 0.35) {
    outV.clipPos = vec4<f32>(0.0, 0.0, -2.0, 1.0);
    outV.uv = vec2<f32>(0.0);
    outV.modeKind = 0.0;
    outV.alphaBase = 0.0;
    return outV;
  }

  let origin = vec3<f32>(sensors[sIdx + 1u], sensors[sIdx + 2u], sensors[sIdx + 3u]);
  let d0 = safeNorm(vec3<f32>(sensors[sIdx + 4u], sensors[sIdx + 5u], sensors[sIdx + 6u]), vec3<f32>(0.0, 0.0, 1.0));
  let v0 = max(sensors[sIdx + 7u], 0.05);
  let v1 = max(sensors[sIdx + 8u], 0.05);
  let v2 = max(sensors[sIdx + 9u], 0.05);
  let maxRange = max(sensors[sIdx + 10u], 0.5);

  let c28 = 0.88294759;
  let s28 = 0.46947156;
  let refUp = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(d0.y) > 0.92);
  let rightDir = safeNorm(cross(d0, refUp), vec3<f32>(-1.0, 0.0, 0.0));
  let dLeft = safeNorm(d0 * c28 - rightDir * s28, d0);
  let dRight = safeNorm(d0 * c28 + rightDir * s28, d0);

  let pFront = origin + d0 * v0;
  let pLeft = origin + dLeft * v1;
  let pRight = origin + dRight * v2;

  let camPos = lab.camTime.xyz;

  var wp = origin;
  var uv = vec2<f32>(0.0);
  var modeKind = 0.0;
  var alphaBase = 0.0;

  if (vid < 18u) {
    let rayIdx = vid / 6u;
    let qIdx = vid % 6u;
    var corners = array<vec2<f32>, 6>(
      vec2<f32>(0.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
      vec2<f32>(0.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0),
    );
    let cu = corners[qIdx];
    var rEnd = pFront;
    var rDir = d0;
    if (rayIdx == 1u) {
      rEnd = pLeft;
      rDir = dLeft;
    } else if (rayIdx == 2u) {
      rEnd = pRight;
      rDir = dRight;
    }
    let along = mix(origin, rEnd, cu.x);
    let toCam = safeNorm(camPos - along, vec3<f32>(0.0, 1.0, 0.0));
    let side = safeNorm(cross(rDir, toCam), rightDir);
    let halfWidth = mix(0.014, 0.022, cu.x);
    wp = along + side * cu.y * halfWidth;
    uv = vec2<f32>(cu.x, cu.y * 0.5 + 0.5);
    modeKind = 0.0;
    alphaBase = select(0.56, 0.78, rayIdx == 0u);
  } else if (vid < 36u) {
    let dotIdx = (vid - 18u) / 6u;
    let qIdx = (vid - 18u) % 6u;
    var corners = array<vec2<f32>, 6>(
      vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
      vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0),
    );
    let cu = corners[qIdx];
    var dPos = pFront;
    var distVal = v0;
    if (dotIdx == 1u) {
      dPos = pLeft;
      distVal = v1;
    } else if (dotIdx == 2u) {
      dPos = pRight;
      distVal = v2;
    }
    let hitValid = distVal < (maxRange - 0.05);
    let toCam = safeNorm(camPos - dPos, vec3<f32>(0.0, 0.0, 1.0));
    let bbRight = safeNorm(cross(vec3<f32>(0.0, 1.0, 0.0), toCam), vec3<f32>(1.0, 0.0, 0.0));
    let bbUp = cross(toCam, bbRight);
    let dotSize = select(0.0, 0.095, hitValid);
    wp = dPos + (bbRight * cu.x + bbUp * cu.y) * dotSize;
    uv = cu;
    modeKind = 1.0;
    alphaBase = select(0.0, 0.95, hitValid);
  } else {
    let fIdx = vid - 36u;
    if (fIdx == 0u) {
      wp = origin;
      uv = vec2<f32>(0.0, 0.5);
    } else if (fIdx == 1u) {
      wp = pLeft;
      uv = vec2<f32>(1.0, 0.0);
    } else if (fIdx == 2u) {
      wp = pFront;
      uv = vec2<f32>(1.0, 0.5);
    } else if (fIdx == 3u) {
      wp = origin;
      uv = vec2<f32>(0.0, 0.5);
    } else if (fIdx == 4u) {
      wp = pFront;
      uv = vec2<f32>(1.0, 0.5);
    } else {
      wp = pRight;
      uv = vec2<f32>(1.0, 1.0);
    }
    modeKind = 2.0;
    alphaBase = 0.095;
  }

  outV.clipPos = lab.viewProj * vec4<f32>(wp, 1.0);
  outV.uv = uv;
  outV.modeKind = modeKind;
  outV.alphaBase = alphaBase;
  return outV;
}

@fragment
fn fs_lidar(inV : LidarOut) -> @location(0) vec4<f32> {
  if (inV.alphaBase <= 0.001) {
    discard;
  }
  let time = lab.camTime.w;
  if (inV.modeKind < 0.5) {
    let radial = abs(inV.uv.y - 0.5) * 2.0;
    let core = exp(-radial * radial * 9.0);
    let halo = exp(-radial * radial * 2.5) * 0.45;
    let alongFade = (1.0 - inV.uv.x * 0.45);
    let pulse = 0.85 + 0.15 * sin(inV.uv.x * 22.0 - time * 14.0);
    let beamCol = mix(vec3<f32>(0.08, 0.82, 1.0), vec3<f32>(0.72, 0.98, 1.0), core);
    return vec4<f32>(beamCol, (core + halo) * alongFade * pulse * inV.alphaBase);
  } else if (inV.modeKind < 1.5) {
    let r = length(inV.uv);
    let core = exp(-r * r * 14.0);
    let ringArg = (r - 0.62) * 8.0;
    let ring = exp(-(ringArg * ringArg)) * 0.65;
    let pulse = 0.86 + 0.14 * sin(time * 9.0);
    let dotCol = mix(vec3<f32>(0.10, 0.88, 1.0), vec3<f32>(0.90, 1.0, 1.0), core);
    return vec4<f32>(dotCol, (core + ring) * pulse * inV.alphaBase);
  } else {
    let distFade = pow(max(1.0 - inV.uv.x, 0.0), 1.35);
    let wave = 0.72 + 0.28 * sin(inV.uv.x * 16.0 - time * 6.5);
    return vec4<f32>(vec3<f32>(0.12, 0.84, 1.0), distFade * wave * inV.alphaBase);
  }
}
`;

// ── Renderer Class ────────────────────────────────────────────────────────────

export class RobotWebGPURenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.device = null;
    this.context = null;
    this.format = 'bgra8unorm';
    this.sampleCount = 4;
    this.width = 0;
    this.height = 0;
    this.disposed = false;

    this.uniformArr = new Float32Array(UNIFORM_FLOATS);
    this.uniformBuf = null;

    this.bodySlot = null;
    this.jointSlot = null;
    this.sensorSlot = null;

    this.depthTex = null;
    this.msaaTex = null;

    this.floorVB = null;
    this.floorVertCount = 0;
    this.boxVB = null;
    this.boxVertCount = 0;
    this.sphereVB = null;
    this.sphereVertCount = 0;
    this.capsuleVB = null;
    this.capsuleVertCount = 0;
    this.servoVB = null;
    this.servoVertCount = 0;

    this.roleMeshes = [];
    this.shapeBufs = [];

    this.bglUniform = null;
    this.bglFloor = null;
    this.bglStorage = null;
    this.bglShape = null;

    this.bgUniform = null;
    this.bgFloor = null;
    this.bgBodies = null;
    this.bgJoints = null;
    this.bgSensors = null;
    this.bgPropBox = null;
    this.bgPropSphere = null;
    this.bgPropCapsule = null;

    this.skyPipe = null;
    this.floorPipe = null;
    this.bodyPipe = null;
    this.jointPipe = null;
    this.lidarPipe = null;
  }

  async init() {
    if (!navigator.gpu) {
      throw new Error('WebGPU is not supported in this browser.');
    }
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      throw new Error('Failed to acquire WebGPU adapter.');
    }
    const device = await adapter.requestDevice();
    if (this.disposed) {
      device.destroy();
      return;
    }

    const context = this.canvas.getContext('webgpu');
    if (!context) {
      device.destroy();
      throw new Error('Failed to acquire WebGPU canvas context.');
    }

    this.device = device;
    this.context = context;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({
      device,
      format: this.format,
      alphaMode: 'opaque',
    });

    this.sampleCount = 4;
    try {
      const probe = device.createTexture({
        size: [4, 4],
        sampleCount: 4,
        format: this.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      probe.destroy();
    } catch {
      this.sampleCount = 1;
    }

    this.uniformBuf = device.createBuffer({
      label: 'robot-uniforms',
      size: UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.bodySlot = makeStorageSlot(device, 'robot-bodies');
    this.jointSlot = makeStorageSlot(device, 'robot-joints');
    this.sensorSlot = makeStorageSlot(device, 'robot-sensors');

    const mkVB = (arr, label) => {
      const buf = device.createBuffer({
        label,
        size: arr.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(buf, 0, arr);
      return buf;
    };

    const floorArr = buildFloorMesh();
    this.floorVB = mkVB(floorArr, 'robot-floor-vb');
    this.floorVertCount = floorArr.length / 9;

    const boxArr = buildBeveledBoxMesh();
    this.boxVB = mkVB(boxArr, 'robot-box-vb');
    this.boxVertCount = boxArr.length / 9;

    const sphereArr = buildSphereMesh(28, 18);
    this.sphereVB = mkVB(sphereArr, 'robot-sphere-vb');
    this.sphereVertCount = sphereArr.length / 9;

    const capsuleArr = buildCapsuleMesh(22, 6);
    this.capsuleVB = mkVB(capsuleArr, 'robot-capsule-vb');
    this.capsuleVertCount = capsuleArr.length / 9;

    const servoArr = buildServoDrumMesh(28);
    this.servoVB = mkVB(servoArr, 'robot-servo-vb');
    this.servoVertCount = servoArr.length / 9;

    this.bglUniform = device.createBindGroupLayout({
      label: 'robot-bgl-uniform',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });

    this.bglFloor = device.createBindGroupLayout({
      label: 'robot-bgl-floor',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'read-only-storage' },
        },
      ],
    });

    this.bglStorage = device.createBindGroupLayout({
      label: 'robot-bgl-storage',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'read-only-storage' },
        },
      ],
    });

    this.bglShape = device.createBindGroupLayout({
      label: 'robot-bgl-shape',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'uniform' },
        },
      ],
    });

    const mkShapeBG = (matchMode, matchVal, label) => {
      const buf = device.createBuffer({
        label,
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(buf, 0, new Float32Array([matchMode, matchVal, 0, 0]));
      this.shapeBufs.push(buf);
      return device.createBindGroup({
        layout: this.bglShape,
        entries: [{ binding: 0, resource: { buffer: buf } }],
      });
    };

    // 11 sculpted skeletal meshes (matchMode = 0, matchVal = role)
    this.roleMeshes = SKELETAL_ROLES.map((role) => {
      const arr = buildRoleMesh(role);
      const vb = mkVB(arr, `robot-role-${role}-vb`);
      const bg = mkShapeBG(0, role, `robot-role-${role}-shape`);
      return { role, vb, vertCount: arr.length / 9, bg };
    });

    // 3 world prop shape meshes (matchMode = 1, matchVal = shapeKind)
    this.bgPropBox = mkShapeBG(1, 0, 'robot-prop-box-shape');
    this.bgPropSphere = mkShapeBG(1, 1, 'robot-prop-sphere-shape');
    this.bgPropCapsule = mkShapeBG(1, 2, 'robot-prop-capsule-shape');

    this.bgUniform = device.createBindGroup({
      layout: this.bglUniform,
      entries: [{ binding: 0, resource: { buffer: this.uniformBuf } }],
    });

    this._rebuildStorageBindGroups();

    const partVBL = [
      {
        arrayStride: 36,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32x2' },
          { shaderLocation: 3, offset: 32, format: 'float32' },
        ],
      },
    ];

    const ms = { count: this.sampleCount };
    const skyLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform] });
    const floorLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglFloor] });
    const bodyLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglStorage, this.bglShape] });
    const storageLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglStorage] });

    const skyMod = device.createShaderModule({ label: 'robot-sky', code: SKY_WGSL });
    this.skyPipe = device.createRenderPipeline({
      label: 'robot-sky-pipe',
      layout: skyLayout,
      vertex: { module: skyMod, entryPoint: 'vs_sky' },
      fragment: { module: skyMod, entryPoint: 'fs_sky', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
      multisample: ms,
    });

    const floorMod = device.createShaderModule({ label: 'robot-floor', code: FLOOR_WGSL });
    this.floorPipe = device.createRenderPipeline({
      label: 'robot-floor-pipe',
      layout: floorLayout,
      vertex: { module: floorMod, entryPoint: 'vs_floor', buffers: partVBL },
      fragment: { module: floorMod, entryPoint: 'fs_floor', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const bodyMod = device.createShaderModule({ label: 'robot-body', code: BODY_WGSL });
    this.bodyPipe = device.createRenderPipeline({
      label: 'robot-body-pipe',
      layout: bodyLayout,
      vertex: { module: bodyMod, entryPoint: 'vs_body', buffers: partVBL },
      fragment: { module: bodyMod, entryPoint: 'fs_body', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const jointMod = device.createShaderModule({ label: 'robot-joint', code: JOINT_WGSL });
    this.jointPipe = device.createRenderPipeline({
      label: 'robot-joint-pipe',
      layout: storageLayout,
      vertex: { module: jointMod, entryPoint: 'vs_joint', buffers: partVBL },
      fragment: { module: jointMod, entryPoint: 'fs_joint', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const lidarMod = device.createShaderModule({ label: 'robot-lidar', code: LIDAR_WGSL });
    this.lidarPipe = device.createRenderPipeline({
      label: 'robot-lidar-pipe',
      layout: storageLayout,
      vertex: { module: lidarMod, entryPoint: 'vs_lidar' },
      fragment: {
        module: lidarMod,
        entryPoint: 'fs_lidar',
        targets: [{ format: this.format, blend: ADDITIVE_BLEND }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: ms,
    });

    this.resize();
  }

  _rebuildStorageBindGroups() {
    this.bgFloor = this.device.createBindGroup({
      layout: this.bglFloor,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this.bodySlot.buffer } },
      ],
    });
    const mk = (slot) => this.device.createBindGroup({
      layout: this.bglStorage,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: slot.buffer } },
      ],
    });
    this.bgBodies = mk(this.bodySlot);
    this.bgJoints = mk(this.jointSlot);
    this.bgSensors = mk(this.sensorSlot);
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
      label: 'robot-depth',
      size: [w, h],
      sampleCount: this.sampleCount,
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });

    if (this.sampleCount > 1) {
      this.msaaTex = this.device.createTexture({
        label: 'robot-msaa',
        size: [w, h],
        sampleCount: this.sampleCount,
        format: this.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
    } else {
      this.msaaTex = null;
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const destroySafe = (res) => {
      if (res && typeof res.destroy === 'function') res.destroy();
    };
    destroySafe(this.depthTex);
    destroySafe(this.msaaTex);
    destroySafe(this.uniformBuf);
    destroySafe(this.floorVB);
    destroySafe(this.boxVB);
    destroySafe(this.sphereVB);
    destroySafe(this.capsuleVB);
    destroySafe(this.servoVB);
    for (const rm of this.roleMeshes) {
      destroySafe(rm?.vb);
    }
    this.roleMeshes = [];
    for (const buf of this.shapeBufs) {
      destroySafe(buf);
    }
    this.shapeBufs = [];
    destroySafe(this.bodySlot?.buffer);
    destroySafe(this.jointSlot?.buffer);
    destroySafe(this.sensorSlot?.buffer);
    this.depthTex = null;
    this.msaaTex = null;
    this.uniformBuf = null;
    this.floorVB = null;
    this.boxVB = null;
    this.sphereVB = null;
    this.capsuleVB = null;
    this.servoVB = null;
    this.bodySlot = null;
    this.jointSlot = null;
    this.sensorSlot = null;
    if (this.device && typeof this.device.destroy === 'function') {
      this.device.destroy();
    }
    this.device = null;
    this.context = null;
  }

  render({
    viewProj,
    invViewProj,
    camPos,
    time = 0,
    bodies,
    bodyCount = 0,
    joints,
    jointCount = 0,
    sensors,
    sensorCount = 0,
    selectedEntityId = -1,
  } = {}) {
    if (this.disposed || !this.device || !this.context) return;
    if (!viewProj || !invViewProj || !camPos) return;

    this.resize();
    if (!this.depthTex || this.width <= 0 || this.height <= 0) return;

    const bCount = Math.max(0, bodyCount | 0);
    const jCount = Math.max(0, jointCount | 0);
    const sCount = Math.max(0, sensorCount | 0);

    const ua = this.uniformArr;
    ua.set(viewProj, 0);
    ua.set(invViewProj, 16);
    ua[32] = finiteOr(camPos[0], 0);
    ua[33] = finiteOr(camPos[1], 1.8);
    ua[34] = finiteOr(camPos[2], 4.0);
    ua[35] = finiteOr(time, 0);
    ua[36] = Number.isFinite(selectedEntityId) ? selectedEntityId : -1;
    ua[37] = bCount;
    ua[38] = jCount;
    ua[39] = sCount;
    this.device.queue.writeBuffer(this.uniformBuf, 0, ua.buffer, ua.byteOffset, UNIFORM_BYTES);

    let needsBindRebuild = false;

    if (bCount > 0 && bodies) {
      const needed = bCount * BODY_STRIDE;
      if (ensureStorageSlot(this.device, this.bodySlot, needed)) needsBindRebuild = true;
      writeFloatSlice(this.device, this.bodySlot, bodies, needed);
    }

    if (jCount > 0 && joints) {
      const needed = jCount * JOINT_STRIDE;
      if (ensureStorageSlot(this.device, this.jointSlot, needed)) needsBindRebuild = true;
      writeFloatSlice(this.device, this.jointSlot, joints, needed);
    }

    if (sCount > 0 && sensors) {
      const needed = sCount * SENSOR_STRIDE;
      if (ensureStorageSlot(this.device, this.sensorSlot, needed)) needsBindRebuild = true;
      writeFloatSlice(this.device, this.sensorSlot, sensors, needed);
    }

    if (needsBindRebuild) {
      this._rebuildStorageBindGroups();
    }

    const swapView = this.context.getCurrentTexture().createView();
    const colorAttachment = this.msaaTex
      ? {
          view: this.msaaTex.createView(),
          resolveTarget: swapView,
          clearValue: { r: 0.055, g: 0.075, b: 0.110, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'discard',
        }
      : {
          view: swapView,
          clearValue: { r: 0.055, g: 0.075, b: 0.110, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        };

    const encoder = this.device.createCommandEncoder({ label: 'robot-frame' });
    const rp = encoder.beginRenderPass({
      label: 'robot-main-pass',
      colorAttachments: [colorAttachment],
      depthStencilAttachment: {
        view: this.depthTex.createView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    });

    // 1. Studio robotics bay backdrop & overhead softboxes
    rp.setPipeline(this.skyPipe);
    rp.setBindGroup(0, this.bgUniform);
    rp.draw(3, 1, 0, 0);

    // 2. Metric engineering floor with contact shadows & glowing foot rings
    rp.setPipeline(this.floorPipe);
    rp.setBindGroup(0, this.bgFloor);
    rp.setVertexBuffer(0, this.floorVB);
    rp.draw(this.floorVertCount, 1, 0, 0);

    // 3. Instanced skeletal android parts (11 sculpted roles) + world props (box/sphere/capsule)
    if (bCount > 0 && bodies) {
      rp.setPipeline(this.bodyPipe);
      rp.setBindGroup(0, this.bgBodies);

      for (const rm of this.roleMeshes) {
        rp.setBindGroup(1, rm.bg);
        rp.setVertexBuffer(0, rm.vb);
        rp.draw(rm.vertCount, bCount, 0, 0);
      }

      rp.setBindGroup(1, this.bgPropBox);
      rp.setVertexBuffer(0, this.boxVB);
      rp.draw(this.boxVertCount, bCount, 0, 0);

      rp.setBindGroup(1, this.bgPropSphere);
      rp.setVertexBuffer(0, this.sphereVB);
      rp.draw(this.sphereVertCount, bCount, 0, 0);

      rp.setBindGroup(1, this.bgPropCapsule);
      rp.setVertexBuffer(0, this.capsuleVB);
      rp.draw(this.capsuleVertCount, bCount, 0, 0);
    }

    // 4. Instanced sleek rotary servo actuator drums
    if (jCount > 0 && joints) {
      rp.setPipeline(this.jointPipe);
      rp.setBindGroup(0, this.bgJoints);
      rp.setVertexBuffer(0, this.servoVB);
      rp.draw(this.servoVertCount, jCount, 0, 0);
    }

    // 5. Additive head LiDAR laser fan beams & endpoint impact dots
    if (sCount > 0 && sensors) {
      rp.setPipeline(this.lidarPipe);
      rp.setBindGroup(0, this.bgSensors);
      rp.draw(42, sCount, 0, 0);
    }

    rp.end();
    this.device.queue.submit([encoder.finish()]);
  }
}
