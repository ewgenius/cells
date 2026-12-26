// Matrix Time Playground — Pure core-spec WebGPU renderer
// Zero external textures, zero optional features, 4x MSAA with clean 1x fallback.
// Passes:
//   1. SKY_WGSL        — Brutalist green Matrix Construct + parallax digital rain columns
//   2. FLOOR_WGSL      — Polished dark marble-slate lobby floor, analytical contact shadows & radial ripples
//   3. BODY_WGSL       — Instanced beveled-box, smooth-sphere & capsule PBR props/architecture/bullets
//   4. NEO_WGSL        — Articulated multi-part procedural Neo with sleek suit & shades (fallback)
//   5. GHOST_NEO_WGSL  — Holographic scanline parallel-timeline Ghost Neo silhouettes
//   6. GHOST_BODY_WGSL — Holographic scanline divergent Ghost Props
//   7. TRAIL_WGSL      — Additive camera-facing concentric Bullet-Time wake ripple ribbons

import {
  BODY_STRIDE,
  PLAYER_STRIDE,
  GHOST_PLAYER_STRIDE,
  GHOST_BODY_STRIDE,
  TRAIL_STRIDE,
  AGENT_STRIDE,
  MAX_AGENTS,
  ACRO_FRONT_FLIP,
  ACRO_WALL_RUN,
  ACRO_WALL_FLIP,
  ACRO_DIVE_ROLL,
  ACRO_KICK_SPIN,
  ACRO_KICK_FLY,
  ACRO_RAGDOLL,
  ACRO_GETUP,
  ALERT_DEAD,
} from './matrix_constants.js';

// Uniform layout: 64 floats = 256 bytes (16-byte aligned)
// [0..15]  viewProj       (mat4x4<f32>)
// [16..31] invViewProj    (mat4x4<f32>)
// [32..35] camTime        (camPos.xyz, wallTime)
// [36..39] timeInfo       (simTime, timeScale, rewinding, bulletAmt)
// [40..43] sceneInfo      (bodyCount, ghostPlayerCount, ghostBodyCount, trailCount)
// [44..47] fxInfo         (forkPulse, forkX, forkZ, neoBoost)
// [48..51] neoAdjust      (feetOffsetY, shadowCount, dashAmt, jumpCharge)
// [52..55] swRing0        (cx, cz, progress01, radiusAndKind)  radius = abs(w), neg=cyan
// [56..59] swRing1        (cx, cz, progress01, radiusAndKind)
// [60..63] swRing2        (cx, cz, progress01, radiusAndKind)
const UNIFORM_FLOATS = 64;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;
const MIN_BUFFER_FLOATS = 64;
const MAX_GHOST_NEOS = 4;
const MAX_SHOCKWAVES = 3;
const SKIN_JOINT_COUNT = 67;
const SKIN_JOINT_UNIFORM_BYTES = 4352; // >= 67 * 64 = 4288, 256-byte aligned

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

function decodeGhostAcro(packed) {
  if (!Number.isFinite(packed) || packed <= 0.001) return { acroKind: 0, acroProg: 0 };
  const kind = Math.floor(packed);
  const prog = Math.max(0, Math.min(1, (packed - kind) / 0.99));
  return { acroKind: kind >= 1 && kind <= 12 ? kind : 0, acroProg: prog };
}

function computeAcroBodyAngles(acroKind, acroProg, wallNx = 0, wallNz = 0, yawAng = 0, ragPitch = 0, ragRoll = 0, fwdVel = 0, rightVel = 0, useUAL = false) {
  const p = Math.max(0, Math.min(1, finiteOr(acroProg, 0)));
  const smoothP = p * p * (3 - 2 * p);
  const sinP = Math.sin(Math.PI * p);
  const fv = finiteOr(fwdVel, 0);
  const rv = finiteOr(rightVel, 0);
  let bodyPitch = 0;
  let bodyRoll = 0;
  let bodySpin = 0;
  let dropY = 0;

  if (acroKind === ACRO_FRONT_FLIP || acroKind === ACRO_DIVE_ROLL) {
    if (fv < -0.6 && Math.abs(fv) >= Math.abs(rv)) {
      // Moving backward: Matrix Backflip / Back-Handspring
      bodyPitch = -Math.PI * 2 * smoothP;
      dropY = (acroKind === ACRO_DIVE_ROLL ? -0.22 : -0.06) * sinP;
    } else if (rv > 0.6 && Math.abs(rv) > Math.abs(fv)) {
      // Strafing right: Right Aerial Cartwheel / Barrel Roll
      bodyRoll = -Math.PI * 2 * smoothP;
      dropY = (acroKind === ACRO_DIVE_ROLL ? -0.22 : -0.06) * sinP;
    } else if (rv < -0.6 && Math.abs(rv) > Math.abs(fv)) {
      // Strafing left: Left Aerial Cartwheel / Barrel Roll
      bodyRoll = Math.PI * 2 * smoothP;
      dropY = (acroKind === ACRO_DIVE_ROLL ? -0.22 : -0.06) * sinP;
    } else if (acroKind === ACRO_DIVE_ROLL && useUAL) {
      // Studio UAL Roll clip already rotates head-over-heels cleanly; avoid double-flipping!
      bodyPitch = 0;
      dropY = 0;
    } else {
      // Moving forward or standing: Forward Somersault / Dive Roll
      bodyPitch = Math.PI * 2 * smoothP;
      dropY = (acroKind === ACRO_DIVE_ROLL ? -0.22 : -0.06) * sinP;
    }
  } else if (acroKind === ACRO_WALL_RUN) {
    // Local +X rotated by rotYPosZ(yaw) is (cos(yaw), 0, -sin(yaw)) = character LEFT.
    // Character RIGHT (-X local) is (-cos(yaw), 0, sin(yaw)).
    // +bodyRoll around +Z tilts head (0,1,0) toward -X (RIGHT), away from a wall on the left.
    const rDot = wallNx * -Math.cos(yawAng) + wallNz * Math.sin(yawAng);
    bodyRoll = (rDot >= 0 ? 1 : -1) * 0.52;
  } else if (acroKind === ACRO_WALL_FLIP) {
    bodyPitch = -Math.PI * 2 * smoothP;
    bodySpin = Math.PI * smoothP;
  } else if (acroKind === ACRO_KICK_SPIN) {
    // Gentle martial-arts lead-in/follow-through so peak extension (p = 0.5) faces straight at the target!
    bodySpin = 0.28 * sinP;
    bodyPitch = Math.max(-0.22, Math.min(0.22, fv * 0.03)) * sinP;
    bodyRoll = Math.max(-0.22, Math.min(0.22, -rv * 0.03)) * sinP;
  } else if (acroKind === ACRO_KICK_FLY) {
    bodyPitch = (-0.32 + Math.max(-0.20, Math.min(0.20, fv * 0.035))) * sinP;
    bodyRoll = (0.28 + Math.max(-0.24, Math.min(0.24, -rv * 0.04))) * sinP;
  } else if (acroKind === ACRO_RAGDOLL) {
    bodyPitch = finiteOr(ragPitch, 0);
    bodyRoll = finiteOr(ragRoll, 0);
    dropY = -0.35;
  } else if (acroKind === ACRO_GETUP) {
    if (useUAL) {
      // Studio UAL LayToIdle clip rises smoothly from ground to standing
      bodyPitch = 0;
      bodyRoll = 0;
      dropY = 0;
    } else {
      const inv = 1 - smoothP;
      bodyPitch = finiteOr(ragPitch, 0) * inv * 0.35;
      bodyRoll = finiteOr(ragRoll, 0) * inv * 0.35;
      dropY = -0.18 * inv;
    }
  }

  return { bodyPitch, bodyRoll, bodySpin, dropY };
}

// Millimeter-locked Katana grip transform in UAL hand_r local space.
// hand_r axes: X=UP, Y=fingers (+0.095m palm center), Z=forward (hilt->tip).
// Rz(PI) keeps det=+1 (CCW winding intact) while placing blade spine toward wrist (-Y)
// and razor edge outward along knuckles (+Y); scale matches physics collider (0.06, 0.06, 0.68).
const KATANA_GRIP_LOCAL = new Float32Array([
  -0.06,  0.0,   0.0,  0.0,
   0.0,  -0.06,  0.0,  0.0,
   0.0,   0.0,   0.68, 0.0,
  -0.015, 0.095, 0.46, 1.0,
]);

function mulMat4Into(dst, a, b) {
  for (let c = 0; c < 4; c++) {
    const bc = c * 4;
    const b0 = b[bc], b1 = b[bc + 1], b2 = b[bc + 2], b3 = b[bc + 3];
    dst[bc]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
    dst[bc + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
    dst[bc + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    dst[bc + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
}

function makeRotX(dst, ang) {
  const c = Math.cos(ang), s = Math.sin(ang);
  dst.set([1, 0, 0, 0,  0, c, s, 0,  0, -s, c, 0,  0, 0, 0, 1]);
}

function makeRotZ(dst, ang) {
  const c = Math.cos(ang), s = Math.sin(ang);
  dst.set([c, s, 0, 0,  -s, c, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1]);
}

function makeRotYPosZ(dst, ang) {
  // Exact match to WGSL rotYPosZ: (x*c + z*s, y, -x*s + z*c)
  const c = Math.cos(ang), s = Math.sin(ang);
  dst.set([c, 0, -s, 0,  0, 1, 0, 0,  s, 0, c, 0,  0, 0, 0, 1]);
}

function makeTrans(dst, x, y, z) {
  dst.set([1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  x, y, z, 1]);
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

// ── Procedural Geometry Builders (CCW outward winding) ───────────────────────

function pushTri(arr, a, b, c, na, nb, nc, tag = 0) {
  arr.push(
    a[0], a[1], a[2], na[0], na[1], na[2], tag,
    b[0], b[1], b[2], nb[0], nb[1], nb[2], tag,
    c[0], c[1], c[2], nc[0], nc[1], nc[2], tag,
  );
}

function pushQuad(arr, a, b, c, d, n, tag = 0) {
  pushTri(arr, a, b, c, n, n, n, tag);
  pushTri(arr, a, c, d, n, n, n, tag);
}

function makeFloorPlane(halfSize = 60, segs = 1) {
  // pos(3), norm(3) = 6 floats/vert
  const arr = [];
  const step = (halfSize * 2) / segs;
  for (let iz = 0; iz < segs; iz++) {
    for (let ix = 0; ix < segs; ix++) {
      const x0 = -halfSize + ix * step;
      const x1 = x0 + step;
      const z0 = -halfSize + iz * step;
      const z1 = z0 + step;
      arr.push(
        x0, 0, z0, 0, 1, 0,
        x0, 0, z1, 0, 1, 0,
        x1, 0, z1, 0, 1, 0,
        x0, 0, z0, 0, 1, 0,
        x1, 0, z1, 0, 1, 0,
        x1, 0, z0, 0, 1, 0,
      );
    }
  }
  return new Float32Array(arr);
}

function makeBeveledBox(half = 1.0, bevel = 0.08) {
  // Slightly chamfered unit cube [-half, +half] with crisp beveled edges for specular catchlights
  // Layout: pos(3), norm(3), tag(1) = 7 floats/vert
  const arr = [];
  const inner = half - bevel;
  const h = half;

  const pushFace = (ax, ay, az, ux, uy, uz, vx, vy, vz) => {
    const n = [ax, ay, az];
    const mk = (s, t) => [
      ax * h + ux * s + vx * t,
      ay * h + uy * s + vy * t,
      az * h + uz * s + vz * t,
    ];
    pushQuad(arr, mk(-inner, -inner), mk(inner, -inner), mk(inner, inner), mk(-inner, inner), n, 0);
  };

  // 6 flat inner faces (CCW outward)
  pushFace(0, 0, 1, 1, 0, 0, 0, 1, 0);
  pushFace(0, 0, -1, -1, 0, 0, 0, 1, 0);
  pushFace(1, 0, 0, 0, 0, -1, 0, 1, 0);
  pushFace(-1, 0, 0, 0, 0, 1, 0, 1, 0);
  pushFace(0, 1, 0, 1, 0, 0, 0, 0, -1);
  pushFace(0, -1, 0, 1, 0, 0, 0, 0, 1);

  const norm3 = (x, y, z) => {
    const l = Math.hypot(x, y, z) || 1;
    return [x / l, y / l, z / l];
  };

  // 12 beveled edges
  const axes = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let ea = 0; ea < 3; ea++) {
    const u = axes[ea];
    const v = axes[(ea + 1) % 3];
    const w = axes[(ea + 2) % 3];
    for (const sv of [-1, 1]) {
      for (const sw of [-1, 1]) {
        const pt = (su, av, aw) => [
          u[0] * su * inner + v[0] * sv * av + w[0] * sw * aw,
          u[1] * su * inner + v[1] * sv * av + w[1] * sw * aw,
          u[2] * su * inner + v[2] * sv * av + w[2] * sw * aw,
        ];
        const a = pt(-1, h, inner);
        const b = pt(1, h, inner);
        const c = pt(1, inner, h);
        const d = pt(-1, inner, h);
        const nv = [v[0] * sv, v[1] * sv, v[2] * sv];
        const nw = [w[0] * sw, w[1] * sw, w[2] * sw];
        const cr = [
          (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
          (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
          (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
        ];
        const outDir = [nv[0] + nw[0], nv[1] + nw[1], nv[2] + nw[2]];
        if (cr[0] * outDir[0] + cr[1] * outDir[1] + cr[2] * outDir[2] >= 0) {
          pushTri(arr, a, b, c, nv, nv, nw, 1);
          pushTri(arr, a, c, d, nv, nw, nw, 1);
        } else {
          pushTri(arr, a, c, b, nv, nw, nv, 1);
          pushTri(arr, a, d, c, nv, nw, nw, 1);
        }
      }
    }
  }

  // 8 corner bevel triangles
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const px = [sx * h, sy * inner, sz * inner];
        const py = [sx * inner, sy * h, sz * inner];
        const pz = [sx * inner, sy * inner, sz * h];
        const nx = [sx, 0, 0];
        const ny = [0, sy, 0];
        const nz = [0, 0, sz];
        const cr = [
          (py[1] - px[1]) * (pz[2] - px[2]) - (py[2] - px[2]) * (pz[1] - px[1]),
          (py[2] - px[2]) * (pz[0] - px[0]) - (py[0] - px[0]) * (pz[2] - px[2]),
          (py[0] - px[0]) * (pz[1] - px[1]) - (py[1] - px[1]) * (pz[0] - px[0]),
        ];
        const outDir = norm3(sx, sy, sz);
        if (cr[0] * outDir[0] + cr[1] * outDir[1] + cr[2] * outDir[2] >= 0) {
          pushTri(arr, px, py, pz, nx, ny, nz, 1);
        } else {
          pushTri(arr, px, pz, py, nx, nz, ny, 1);
        }
      }
    }
  }

  return new Float32Array(arr);
}

function makeSphere(lonSegs = 22, latSegs = 14) {
  const arr = [];
  const pt = (u, v) => {
    const phi = u * Math.PI * 2;
    const th = v * Math.PI;
    const st = Math.sin(th);
    return [st * Math.cos(phi), Math.cos(th), st * Math.sin(phi)];
  };
  for (let iy = 0; iy < latSegs; iy++) {
    const v0 = iy / latSegs;
    const v1 = (iy + 1) / latSegs;
    for (let ix = 0; ix < lonSegs; ix++) {
      const u0 = ix / lonSegs;
      const u1 = (ix + 1) / lonSegs;
      const p00 = pt(u0, v0);
      const p10 = pt(u1, v0);
      const p11 = pt(u1, v1);
      const p01 = pt(u0, v1);
      if (iy > 0) pushTri(arr, p00, p11, p10, p00, p11, p10, 0);
      if (iy < latSegs - 1) pushTri(arr, p00, p01, p11, p00, p01, p11, 0);
    }
  }
  return new Float32Array(arr);
}

function makeCapsule(lonSegs = 18, capSegs = 6) {
  // Unit capsule centered at origin, radius = 1, half cylinder height = 0.5 (total height = 3, scaled by hx/hy/hz)
  const arr = [];
  const cylH = 0.5;
  const r = 1.0;

  const pushBand = (y0, r0, ny0, y1, r1, ny1) => {
    for (let ix = 0; ix < lonSegs; ix++) {
      const a0 = (ix / lonSegs) * Math.PI * 2;
      const a1 = ((ix + 1) / lonSegs) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const n0r = Math.sqrt(Math.max(0, 1 - ny0 * ny0));
      const n1r = Math.sqrt(Math.max(0, 1 - ny1 * ny1));
      const p00 = [r0 * c0, y0, r0 * s0];
      const p10 = [r0 * c1, y0, r0 * s1];
      const p11 = [r1 * c1, y1, r1 * s1];
      const p01 = [r1 * c0, y1, r1 * s0];
      const n00 = [n0r * c0, ny0, n0r * s0];
      const n10 = [n0r * c1, ny0, n0r * s1];
      const n11 = [n1r * c1, ny1, n1r * s1];
      const n01 = [n1r * c0, ny1, n1r * s0];
      pushTri(arr, p00, p11, p10, n00, n11, n10, 0);
      pushTri(arr, p00, p01, p11, n00, n01, n11, 0);
    }
  };

  // Top hemisphere
  for (let i = 0; i < capSegs; i++) {
    const t0 = (i / capSegs) * (Math.PI * 0.5);
    const t1 = ((i + 1) / capSegs) * (Math.PI * 0.5);
    pushBand(
      cylH + Math.cos(t0) * r * 0.5, Math.sin(t0) * r, Math.cos(t0),
      cylH + Math.cos(t1) * r * 0.5, Math.sin(t1) * r, Math.cos(t1),
    );
  }
  // Cylinder body
  pushBand(cylH, r, 0, -cylH, r, 0);
  // Bottom hemisphere
  for (let i = 0; i < capSegs; i++) {
    const t0 = Math.PI * 0.5 + (i / capSegs) * (Math.PI * 0.5);
    const t1 = Math.PI * 0.5 + ((i + 1) / capSegs) * (Math.PI * 0.5);
    pushBand(
      -cylH + Math.cos(t0) * r * 0.5, Math.sin(t0) * r, Math.cos(t0),
      -cylH + Math.cos(t1) * r * 0.5, Math.sin(t1) * r, Math.cos(t1),
    );
  }
  return new Float32Array(arr);
}

function addLocalBox(arr, cx, cy, cz, hx, hy, hz, tag = 0) {
  const x0 = cx - hx, x1 = cx + hx;
  const y0 = cy - hy, y1 = cy + hy;
  const z0 = cz - hz, z1 = cz + hz;
  pushQuad(arr, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], tag);
  pushQuad(arr, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], tag);
  pushQuad(arr, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], tag);
  pushQuad(arr, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], tag);
  pushQuad(arr, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], tag);
  pushQuad(arr, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], tag);
}

function makeLadderMesh() {
  // Unit [-1..1] ladder scaled by (hx, hy, hz) in BODY_WGSL for shape_kind == 3
  // Twin vertical steel side rails at x = ±0.42 (tag 0), 8 horizontal emerald rungs (tag 1)
  const arr = [];
  addLocalBox(arr, -0.42, 0.0, 0.0, 0.085, 1.0, 0.55, 0);
  addLocalBox(arr,  0.42, 0.0, 0.0, 0.085, 1.0, 0.55, 0);
  const rungCount = 8;
  for (let i = 0; i < rungCount; i++) {
    const t = i / (rungCount - 1);
    const ry = -0.92 + t * 1.84;
    addLocalBox(arr, 0.0, ry, 0.0, 0.42, 0.042, 0.42, 1);
  }
  return new Float32Array(arr);
}

function pushTriOut(arr, a, b, c, outHint, tag) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const nl = Math.hypot(nx, ny, nz) || 1;
  nx /= nl; ny /= nl; nz /= nl;
  if (nx * outHint[0] + ny * outHint[1] + nz * outHint[2] >= 0) {
    const n = [nx, ny, nz];
    pushTri(arr, a, b, c, n, n, n, tag);
  } else {
    const n = [-nx, -ny, -nz];
    pushTri(arr, a, c, b, n, n, n, tag);
  }
}

function pushQuadOut(arr, a, b, c, d, outHint, tag) {
  pushTriOut(arr, a, b, c, outHint, tag);
  pushTriOut(arr, a, c, d, outHint, tag);
}

function makeKatanaMesh() {
  // Unit [-1..1] sculpted katana oriented along Z (scaled by collider hx=0.06, hy=0.06, hz=0.68)
  // tag 0 = tsuka hilt (-Z), tag 1 = tsuba guard & habaki collar, tag 2 = curved Damascus steel blade (+Z)
  const arr = [];

  const pushPrismRing = (ringA, ringB, centerA, centerB, tag) => {
    const n = ringA.length;
    const midC = [(centerA[0] + centerB[0]) * 0.5, (centerA[1] + centerB[1]) * 0.5, (centerA[2] + centerB[2]) * 0.5];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a = ringA[i], b = ringA[j], c = ringB[j], d = ringB[i];
      const fMid = [
        (a[0] + b[0] + c[0] + d[0]) * 0.25 - midC[0],
        (a[1] + b[1] + c[1] + d[1]) * 0.25 - midC[1],
        (a[2] + b[2] + c[2] + d[2]) * 0.25 - midC[2],
      ];
      pushQuadOut(arr, a, b, c, d, fMid, tag);
    }
  };

  const pushCap = (ring, center, outHint, tag) => {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      pushTriOut(arr, center, ring[i], ring[(i + 1) % n], outHint, tag);
    }
  };

  const mkOvalRing = (z, cy, rx, ry, segs) => {
    const r = [];
    for (let i = 0; i < segs; i++) {
      const ang = (i / segs) * Math.PI * 2;
      r.push([Math.cos(ang) * rx, cy + Math.sin(ang) * ry, z]);
    }
    return r;
  };

  // 1. Tsuka hilt (z in [-1.00, -0.44], tag 0)
  const hiltRing0 = mkOvalRing(-1.00, -0.04, 0.27, 0.39, 8);
  const hiltRing1 = mkOvalRing(-0.72, -0.015, 0.29, 0.42, 8);
  const hiltRing2 = mkOvalRing(-0.44, 0.0, 0.29, 0.44, 8);
  pushCap(hiltRing0, [0, -0.04, -1.00], [0, 0, -1], 0);
  pushPrismRing(hiltRing0, hiltRing1, [0, -0.04, -1.00], [0, -0.015, -0.72], 0);
  pushPrismRing(hiltRing1, hiltRing2, [0, -0.015, -0.72], [0, 0, -0.44], 0);

  // 2. Tsuba guard disc (z in [-0.44, -0.37], tag 1)
  const tsubaA = mkOvalRing(-0.44, 0.0, 0.96, 0.98, 10);
  const tsubaB = mkOvalRing(-0.37, 0.0, 0.96, 0.98, 10);
  pushCap(tsubaA, [0, 0, -0.44], [0, 0, -1], 1);
  pushPrismRing(tsubaA, tsubaB, [0, 0, -0.44], [0, 0, -0.37], 1);
  pushCap(tsubaB, [0, 0, -0.37], [0, 0, 1], 1);

  // 3. Habaki brass collar (z in [-0.37, -0.29], tag 1)
  const habA = mkOvalRing(-0.37, 0.0, 0.22, 0.48, 6);
  const habB = mkOvalRing(-0.29, 0.005, 0.19, 0.42, 6);
  pushPrismRing(habA, habB, [0, 0, -0.37], [0, 0.005, -0.29], 1);

  // 4. Gently curved, tapered Damascus steel blade (z in [-0.29, +0.86], tag 2)
  const segs = 10;
  const bladeRings = [];
  const bladeCenters = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const z = -0.29 + t * 1.15;
    const cy = 0.28 * t * t;
    const w = 0.175 * (1 - t * 0.48);
    const hSpine = 0.28 * (1 - t * 0.30);
    const hEdge = 0.35 * (1 - t * 0.34);
    bladeRings.push([
      [0.0, cy + hSpine, z],  // 0 mune (spine top)
      [w,   cy + 0.02,   z],  // 1 right shinogi ridge
      [0.0, cy - hEdge,  z],  // 2 ha (razor cutting edge)
      [-w,  cy + 0.02,   z],  // 3 left shinogi ridge
    ]);
    bladeCenters.push([0, cy, z]);
  }
  for (let i = 0; i < segs; i++) {
    pushPrismRing(bladeRings[i], bladeRings[i + 1], bladeCenters[i], bladeCenters[i + 1], 2);
  }

  // 5. Sharp kissaki tip (z in [+0.86, +1.00], tag 2)
  const tipRing = bladeRings[segs];
  const tipC = bladeCenters[segs];
  const tipPt = [0.0, 0.46, 1.00];
  for (let i = 0; i < 4; i++) {
    const a = tipRing[i];
    const b = tipRing[(i + 1) % 4];
    const outH = [
      (a[0] + b[0]) * 0.5 - tipC[0],
      (a[1] + b[1]) * 0.5 - tipC[1],
      0.35,
    ];
    pushTriOut(arr, a, b, tipPt, outH, 2);
  }

  return new Float32Array(arr);
}

// ── Sculpted Articulated Neo Procedural Mesh ─────────────────────────────────
// Each vertex: pos(3), norm(3), partId(1) = 7 floats/vert
// Local space: feet at y = 0, head top at y ≈ 1.84, facing -Z.

function addPartBox(arr, cx, cy, cz, hx, hy, hz, partId, taperTopX = 1, taperTopZ = 1, tiltX = 0) {
  const c = Math.cos(tiltX), s = Math.sin(tiltX);
  const xform = (x, y, z) => {
    const ry = y * c - z * s;
    const rz = y * s + z * c;
    return [cx + x, cy + ry, cz + rz];
  };
  const nform = (nx, ny, nz) => {
    const ry = ny * c - nz * s;
    const rz = ny * s + nz * c;
    const l = Math.hypot(nx, ry, rz) || 1;
    return [nx / l, ry / l, rz / l];
  };
  const tx = hx * taperTopX;
  const tz = hz * taperTopZ;
  const p = [
    xform(-hx, -hy, -hz), // 0
    xform( hx, -hy, -hz), // 1
    xform( hx, -hy,  hz), // 2
    xform(-hx, -hy,  hz), // 3
    xform(-tx,  hy, -tz), // 4
    xform( tx,  hy, -tz), // 5
    xform( tx,  hy,  tz), // 6
    xform(-tx,  hy,  tz), // 7
  ];
  // Front (-Z is Neo's facing front)
  pushQuad(arr, p[1], p[0], p[4], p[5], nform(0, 0, -1), partId);
  // Back (+Z)
  pushQuad(arr, p[3], p[2], p[6], p[7], nform(0, 0, 1), partId);
  // Right (+X)
  pushQuad(arr, p[2], p[1], p[5], p[6], nform(1, 0, 0), partId);
  // Left (-X)
  pushQuad(arr, p[0], p[3], p[7], p[4], nform(-1, 0, 0), partId);
  // Top (+Y)
  pushQuad(arr, p[4], p[7], p[6], p[5], nform(0, 1, 0), partId);
  // Bottom (-Y)
  pushQuad(arr, p[0], p[1], p[2], p[3], nform(0, -1, 0), partId);
}

function addPartEllipsoid(arr, cx, cy, cz, rx, ry, rz, partId, lonSegs = 12, latSegs = 8) {
  const pt = (u, v) => {
    const phi = u * Math.PI * 2;
    const th = v * Math.PI;
    const st = Math.sin(th);
    const dx = st * Math.cos(phi);
    const dy = Math.cos(th);
    const dz = st * Math.sin(phi);
    const nLen = Math.hypot(dx / rx, dy / ry, dz / rz) || 1;
    return {
      p: [cx + dx * rx, cy + dy * ry, cz + dz * rz],
      n: [(dx / rx) / nLen, (dy / ry) / nLen, (dz / rz) / nLen],
    };
  };
  for (let iy = 0; iy < latSegs; iy++) {
    const v0 = iy / latSegs;
    const v1 = (iy + 1) / latSegs;
    for (let ix = 0; ix < lonSegs; ix++) {
      const u0 = ix / lonSegs;
      const u1 = (ix + 1) / lonSegs;
      const a = pt(u0, v0);
      const b = pt(u1, v0);
      const c = pt(u1, v1);
      const d = pt(u0, v1);
      if (iy > 0) pushTri(arr, a.p, c.p, b.p, a.n, c.n, b.n, partId);
      if (iy < latSegs - 1) pushTri(arr, a.p, d.p, c.p, a.n, d.n, c.n, partId);
    }
  }
}

function makeNeoMesh() {
  const arr = [];
  // Part IDs:
  // 0 head (fair skin)
  // 1 swept dark hair
  // 2 obsidian sunglasses (emerald sheen)
  // 3 torso tailored black suit
  // 8 left upper arm
  // 9 left forearm + hand
  // 10 right upper arm (raises when holding!)
  // 11 right forearm + open palm (telekinetic hand!)
  // 12 left thigh
  // 13 left shin + glossy boot
  // 14 right thigh
  // 15 right shin + glossy boot
  // 16 collar / tie / belt accent
  // 17 telekinetic emerald palm orb (scaled dynamically by hold_flag!)

  // ── Head, Hair & Iconic Narrow Sunglasses (pivot around neck y=1.48) ──
  addPartEllipsoid(arr, 0, 1.66, -0.01, 0.105, 0.132, 0.112, 0, 14, 9); // Head
  addPartBox(arr, 0, 1.535, -0.01, 0.052, 0.055, 0.052, 0, 1.0, 1.0, 0); // Neck
  // Swept slick dark hair cap
  addPartEllipsoid(arr, 0, 1.715, 0.012, 0.112, 0.095, 0.118, 1, 12, 7);
  addPartBox(arr, 0, 1.73, -0.055, 0.088, 0.032, 0.068, 1, 0.92, 0.85, -0.18);
  // Narrow obsidian Matrix sunglasses wrapping slightly across front (-Z)
  addPartBox(arr, -0.044, 1.675, -0.112, 0.040, 0.016, 0.018, 2, 0.96, 1.0, 0);
  addPartBox(arr,  0.044, 1.675, -0.112, 0.040, 0.016, 0.018, 2, 0.96, 1.0, 0);
  addPartBox(arr,  0.0,   1.677, -0.116, 0.016, 0.006, 0.012, 2, 1.0, 1.0, 0); // Bridge
  addPartBox(arr, -0.092, 1.677, -0.068, 0.008, 0.008, 0.048, 2, 1.0, 1.0, 0); // Left temple
  addPartBox(arr,  0.092, 1.677, -0.068, 0.008, 0.008, 0.048, 2, 1.0, 1.0, 0); // Right temple

  // ── Torso Tailored Black Suit & Crisp Collar/Tie ──
  addPartBox(arr, 0, 1.24, 0.0, 0.195, 0.255, 0.115, 3, 1.18, 1.08, 0); // Chest/shoulders
  addPartBox(arr, 0, 0.96, 0.0, 0.158, 0.105, 0.102, 3, 1.08, 1.05, 0); // Waist/pelvis
  // High sleek collar
  addPartBox(arr, 0, 1.505, 0.032, 0.095, 0.045, 0.062, 3, 1.06, 1.0, 0);
  addPartBox(arr, -0.075, 1.49, -0.042, 0.028, 0.052, 0.065, 3, 0.85, 0.9, 0.12);
  addPartBox(arr,  0.075, 1.49, -0.042, 0.028, 0.052, 0.065, 3, 0.85, 0.9, 0.12);
  // Subtle crisp tie / lapel / belt sheen
  addPartBox(arr, 0, 1.32, -0.122, 0.026, 0.165, 0.014, 16, 1.25, 1.0, 0); // Tie / front seam
  addPartBox(arr, 0, 0.99, -0.002, 0.166, 0.028, 0.108, 16, 1.0, 1.0, 0); // Belt buckle rim

  // ── Left Arm (shoulder pivot: -0.245, 1.43, 0; elbow: -0.265, 1.14, 0) ──
  addPartBox(arr, -0.255, 1.29, 0.0, 0.056, 0.155, 0.058, 8, 1.12, 1.08, 0);
  addPartBox(arr, -0.265, 1.01, -0.01, 0.046, 0.145, 0.048, 9, 1.06, 1.06, 0);
  addPartEllipsoid(arr, -0.265, 0.85, -0.018, 0.038, 0.052, 0.034, 9, 8, 6); // Left hand

  // ── Right Arm (shoulder pivot: +0.245, 1.43, 0; elbow: +0.265, 1.14, 0) ──
  addPartBox(arr,  0.255, 1.29, 0.0, 0.056, 0.155, 0.058, 10, 1.12, 1.08, 0);
  addPartBox(arr,  0.265, 1.01, -0.01, 0.046, 0.145, 0.048, 11, 1.06, 1.06, 0);
  addPartEllipsoid(arr,  0.265, 0.85, -0.018, 0.040, 0.052, 0.036, 11, 8, 6); // Right palm

  // ── Telekinetic Emerald Palm Orb (partId 17, attached to right hand) ──
  addPartEllipsoid(arr, 0.265, 0.82, -0.095, 0.068, 0.068, 0.068, 17, 10, 7);

  // ── Left Leg (hip: -0.098, 0.89, 0; knee: -0.098, 0.48, 0) ──
  addPartBox(arr, -0.098, 0.69, 0.0, 0.068, 0.215, 0.074, 12, 1.10, 1.08, 0);
  addPartBox(arr, -0.098, 0.28, 0.005, 0.054, 0.205, 0.060, 13, 1.12, 1.10, 0);
  // Glossy black boot
  addPartBox(arr, -0.098, 0.055, -0.052, 0.056, 0.055, 0.118, 13, 0.90, 0.86, 0);

  // ── Right Leg (hip: +0.098, 0.89, 0; knee: +0.098, 0.48, 0) ──
  addPartBox(arr,  0.098, 0.69, 0.0, 0.068, 0.215, 0.074, 14, 1.10, 1.08, 0);
  addPartBox(arr,  0.098, 0.28, 0.005, 0.054, 0.205, 0.060, 15, 1.12, 1.10, 0);
  // Glossy black boot
  addPartBox(arr,  0.098, 0.055, -0.052, 0.056, 0.055, 0.118, 15, 0.90, 0.86, 0);

  return new Float32Array(arr);
}

// ── WGSL Shaders (strictly zero W3C WGSL reserved words!) ───────────────────

const COMMON_UNIFORM_WGSL = /* wgsl */ `
struct SceneUniform {
  viewProj: mat4x4<f32>,
  invViewProj: mat4x4<f32>,
  camTime: vec4<f32>,   // camPos.xyz, wallTime
  timeInfo: vec4<f32>,  // simTime, timeScale, rewAmt, btAmt
  sceneInfo: vec4<f32>, // bodyCnt, ghostPCnt, ghostBCnt, trailCnt
  fxInfo: vec4<f32>,    // forkPulse, forkX, forkZ, neoBoost
  neoAdjust: vec4<f32>, // feetOffsetY, shadowCnt, dashAmt, jumpCharge
  swRing0: vec4<f32>,   // cx, cz, progress01, radiusSigned (>0 emerald, <0 cyan)
  swRing1: vec4<f32>,
  swRing2: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uScene: SceneUniform;

fn mtxQRot(q: vec4<f32>, v: vec3<f32>) -> vec3<f32> {
  let tv = 2.0 * cross(q.xyz, v);
  return v + q.w * tv + cross(q.xyz, tv);
}

fn mtxBranchTint(brId: f32) -> vec3<f32> {
  let bi = i32(round(brId)) % 4;
  if (bi == 1) { return vec3<f32>(0.22, 0.91, 1.00); } // Cyan B
  if (bi == 2) { return vec3<f32>(1.00, 0.82, 0.36); } // Gold C
  if (bi == 3) { return vec3<f32>(1.00, 0.37, 0.77); } // Magenta D
  return vec3<f32>(0.22, 1.00, 0.53);                  // Emerald A
}

fn mtxHash12(pv: vec2<f32>) -> f32 {
  var p3 = fract(vec3<f32>(pv.xyx) * 0.1031);
  p3 = p3 + dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

fn mtxFog(colIn: vec3<f32>, dist: f32, btAmt: f32, rewAmt: f32) -> vec3<f32> {
  let fogBase = vec3<f32>(0.018, 0.044, 0.032);
  let fogBt   = vec3<f32>(0.014, 0.068, 0.042);
  let fogRew  = vec3<f32>(0.016, 0.046, 0.068);
  let fCol = mix(mix(fogBase, fogBt, btAmt * 0.75), fogRew, rewAmt * 0.85);
  let fAmt = 1.0 - exp(-dist * 0.022);
  return mix(colIn, fCol, clamp(fAmt, 0.0, 0.92));
}
`;

// Pass 1: Brutalist green Matrix Construct sky + parallax digital rain columns
const SKY_WGSL = /* wgsl */ `
${COMMON_UNIFORM_WGSL}

struct SkyOut {
  @builtin(position) clipPt: vec4<f32>,
  @location(0) ndcPt: vec2<f32>,
};

@vertex
fn vsSky(@builtin(vertex_index) vid: u32) -> SkyOut {
  var outV: SkyOut;
  let px = f32((vid << 1u) & 2u) * 2.0 - 1.0;
  let py = f32(vid & 2u) * 2.0 - 1.0;
  outV.clipPt = vec4<f32>(px, py, 0.9999, 1.0);
  outV.ndcPt = vec2<f32>(px, py);
  return outV;
}

fn rainLayer(angU: f32, elevV: f32, cols: f32, rows: f32, flowT: f32, seedOff: f32) -> vec2<f32> {
  let cellX = floor(angU * cols + seedOff);
  let localX = fract(angU * cols + seedOff);
  let laneRnd = mtxHash12(vec2<f32>(cellX, seedOff * 13.7));
  let spd = 0.55 + laneRnd * 1.15;
  let yScroll = elevV * rows + flowT * spd + laneRnd * 37.0;
  let cellY = floor(yScroll);
  let localY = fract(yScroll);

  // Thin crisp column stroke
  let xMask = smoothstep(0.46, 0.24, abs(localX - 0.5));
  // Repeating falling rain streak head + exponential decay tail
  let streakPhase = fract((elevV * 1.45 + flowT * spd * 0.14 + laneRnd * 11.3));
  let trail = pow(clamp(1.0 - streakPhase, 0.0, 1.0), 3.4);
  let headGlow = smoothstep(0.055, 0.0, streakPhase);

  // Procedural pseudo-glyph dot matrix inside each cell
  let gTick = floor(flowT * 4.5 + laneRnd * 9.0 + cellY * 1.7);
  let gx = floor(localX * 3.0);
  let gy = floor(localY * 4.0);
  let gBit = step(0.42, mtxHash12(vec2<f32>(cellX * 5.3 + gx, gTick * 1.13 + gy + cellY)));

  let fadeSparse = smoothstep(0.18, 0.55, laneRnd);
  let bodyVal = xMask * gBit * trail * fadeSparse;
  let headVal = xMask * gBit * headGlow * fadeSparse;
  return vec2<f32>(bodyVal, headVal);
}

@fragment
fn fsSky(inF: SkyOut) -> @location(0) vec4<f32> {
  let wNear = uScene.invViewProj * vec4<f32>(inF.ndcPt, 0.0, 1.0);
  let wFar  = uScene.invViewProj * vec4<f32>(inF.ndcPt, 1.0, 1.0);
  let rayD  = normalize(wFar.xyz / wFar.w - wNear.xyz / wNear.w);

  let wallT  = uScene.camTime.w;
  let simT   = uScene.timeInfo.x;
  let rewAmt = uScene.timeInfo.z;
  let btAmt  = uScene.timeInfo.w;
  let forkP  = uScene.fxInfo.x;

  // Base moody emerald-slate brutalist gradient
  let hAmt = clamp(rayD.y * 0.5 + 0.5, 0.0, 1.0);
  let zenith = vec3<f32>(0.010, 0.024, 0.018);
  let horizon = mix(vec3<f32>(0.032, 0.095, 0.062), vec3<f32>(0.028, 0.088, 0.130), rewAmt * 0.85);
  let deepLow = vec3<f32>(0.008, 0.018, 0.014);
  var skyCol = mix(horizon, zenith, smoothstep(0.45, 0.98, hAmt));
  skyCol = mix(deepLow, skyCol, smoothstep(0.28, 0.52, hAmt));

  // Subtle brutalist lobby monolith silhouettes near the horizon
  let az = atan2(rayD.z, rayD.x);
  let azU = az * 0.15915494 + 0.5;
  let blkIdx = floor(azU * 26.0);
  let blkH = 0.04 + mtxHash12(vec2<f32>(blkIdx, 4.1)) * 0.18;
  let blkEdge = smoothstep(0.06, 0.12, fract(azU * 26.0)) * smoothstep(0.94, 0.88, fract(azU * 26.0));
  if (rayD.y > -0.02 && rayD.y < blkH) {
    let monoCol = vec3<f32>(0.012, 0.026, 0.020);
    skyCol = mix(skyCol, monoCol, blkEdge * 0.55);
    // Faint architectural window grid band on monoliths
    let winRow = step(0.76, fract(rayD.y * 42.0)) * step(0.55, fract(azU * 104.0));
    let winLit = step(0.72, mtxHash12(vec2<f32>(blkIdx, floor(rayD.y * 42.0))));
    skyCol += vec3<f32>(0.03, 0.16, 0.09) * winRow * winLit * blkEdge * 0.45;
  }

  // Digital rain speed slows in Bullet-Time and reverses upward in Rewind!
  let rainFlow = mix(simT * 1.1 + wallT * 0.12, -wallT * 1.85, rewAmt);
  let elev = clamp(rayD.y * 0.85 + 0.35, -0.5, 1.4);

  let rFar  = rainLayer(azU, elev, 72.0, 26.0, rainFlow * 0.65, 1.3);
  let rMid  = rainLayer(azU, elev, 44.0, 18.0, rainFlow * 1.05, 7.9);
  let rNear = rainLayer(azU, elev, 26.0, 12.0, rainFlow * 1.45, 15.2);

  let elevFade = smoothstep(-0.08, 0.18, rayD.y) * smoothstep(1.02, 0.25, rayD.y);
  let rainGain = (0.42 + btAmt * 0.58 + rewAmt * 0.32) * elevFade;

  let trailTint = mix(vec3<f32>(0.08, 0.85, 0.38), vec3<f32>(0.12, 0.84, 1.00), rewAmt * 0.9);
  let headTint  = mix(vec3<f32>(0.68, 1.00, 0.82), vec3<f32>(0.76, 0.96, 1.00), rewAmt * 0.9);

  skyCol += (trailTint * (rFar.x * 0.32 + rMid.x * 0.48 + rNear.x * 0.62)
           + headTint  * (rFar.y * 0.35 + rMid.y * 0.65 + rNear.y * 0.95)) * rainGain;

  // Overhead subtle cool emerald skylight softboxes
  let topGlow = pow(clamp(rayD.y, 0.0, 1.0), 4.0) * (0.08 + btAmt * 0.09);
  skyCol += vec3<f32>(0.10, 0.42, 0.24) * topGlow;

  // Horizon volumetric rim glow
  let horBand = exp(-abs(rayD.y) * 9.5);
  let horTint = mix(vec3<f32>(0.09, 0.42, 0.22), vec3<f32>(0.10, 0.36, 0.56), rewAmt);
  skyCol += horTint * horBand * (0.35 + btAmt * 0.25 + forkP * 0.35);

  // Brief golden-emerald pulse across the sky on timeline fork
  skyCol += vec3<f32>(0.42, 0.34, 0.08) * forkP * 0.28 * horBand;

  return vec4<f32>(skyCol, 1.0);
}
`;

// Pass 2: Polished dark marble-slate Matrix lobby floor + contact shadows + radial shockwaves
const FLOOR_WGSL = /* wgsl */ `
${COMMON_UNIFORM_WGSL}

@group(0) @binding(1) var<storage, read> fBodies: array<f32>;
@group(0) @binding(2) var<storage, read> fPlayer: array<f32>;

struct FlIn {
  @location(0) pLoc: vec3<f32>,
  @location(1) nLoc: vec3<f32>,
};

struct FlOut {
  @builtin(position) clipPt: vec4<f32>,
  @location(0) wPos: vec3<f32>,
};

@vertex
fn vsFloor(vIn: FlIn) -> FlOut {
  var outV: FlOut;
  outV.wPos = vIn.pLoc;
  outV.clipPt = uScene.viewProj * vec4<f32>(vIn.pLoc, 1.0);
  return outV;
}

@fragment
fn fsFloor(inF: FlOut) -> @location(0) vec4<f32> {
  let wp = inF.wPos;
  let camP = uScene.camTime.xyz;
  let wallT = uScene.camTime.w;
  let simT = uScene.timeInfo.x;
  let rewAmt = uScene.timeInfo.z;
  let btAmt = uScene.timeInfo.w;
  let forkP = uScene.fxInfo.x;
  let forkXZ = uScene.fxInfo.yz;
  let bodyCnt = u32(uScene.sceneInfo.x);

  let viewVec = camP - wp;
  let camDist = length(viewVec);
  let vDir = viewVec / max(camDist, 1e-4);

  // Dark polished green-veined marble slab tiling (2m x 2m lobby tiles)
  let tileUv = wp.xz * 0.5;
  let tileId = floor(tileUv);
  let tileF = fract(tileUv);
  let seamX = smoothstep(0.022, 0.0, tileF.x) + smoothstep(0.978, 1.0, tileF.x);
  let seamZ = smoothstep(0.022, 0.0, tileF.y) + smoothstep(0.978, 1.0, tileF.y);
  let seamAmt = clamp(seamX + seamZ, 0.0, 1.0);

  // Subtle marble vein pattern per tile
  let tRnd = mtxHash12(tileId + vec2<f32>(11.7, 3.1));
  let veinPhase = wp.x * 0.85 + wp.z * 0.55 + sin(wp.x * 1.4 - wp.z * 1.1 + tRnd * 6.28) * 0.65;
  let vein = smoothstep(0.84, 0.99, abs(sin(veinPhase * 2.1)));
  let slabVar = 0.88 + tRnd * 0.24;

  var baseCol = vec3<f32>(0.028, 0.040, 0.036) * slabVar;
  baseCol = mix(baseCol, vec3<f32>(0.075, 0.140, 0.105), vein * 0.42);
  // Crisp dark beveled grout seams with very faint emerald bounce in bullet-time
  baseCol = mix(baseCol, vec3<f32>(0.010, 0.018, 0.015), seamAmt * 0.78);
  baseCol += vec3<f32>(0.04, 0.24, 0.13) * seamAmt * btAmt * 0.16;

  // Fine inner meter tick line
  let subF = fract(wp.xz);
  let subLine = (smoothstep(0.010, 0.0, subF.x) + smoothstep(0.010, 0.0, subF.y)) * 0.18;
  baseCol += vec3<f32>(0.06, 0.18, 0.12) * subLine * (1.0 - seamAmt);

  // Fresnel sky/rain reflection on polished marble lobby floor
  let fres = pow(1.0 - clamp(vDir.y, 0.0, 1.0), 4.0);
  let rDir = reflect(-vDir, vec3<f32>(0.0, 1.0, 0.0));
  let rAz = atan2(rDir.z, rDir.x) * 0.15915494 + 0.5;
  let reflRain = smoothstep(0.72, 0.95, sin(rAz * 96.0 + tRnd * 2.0)) *
                 smoothstep(0.3, 0.9, fract(rDir.y * 5.0 + simT * 0.5));
  let reflCol = mix(vec3<f32>(0.05, 0.22, 0.13), vec3<f32>(0.06, 0.22, 0.34), rewAmt);
  baseCol += reflCol * (0.28 + reflRain * 0.45) * fres * (1.0 - seamAmt * 0.65);

  // Overhead bay softbox specular highlight
  let lDir = normalize(vec3<f32>(0.32, 0.88, 0.36));
  let hVec = normalize(lDir + vDir);
  let spec = pow(clamp(hVec.y, 0.0, 1.0), 42.0) * (0.34 + 0.2 * tRnd);
  baseCol += vec3<f32>(0.30, 0.65, 0.46) * spec * (1.0 - seamAmt * 0.7);

  // Analytical soft contact shadow under Neo
  var shadowMul = 1.0;
  let neoXZ = vec2<f32>(fPlayer[0], fPlayer[2]);
  let neoH = max(0.0, fPlayer[1] - uScene.neoAdjust.x);
  let neoDist = length(wp.xz - neoXZ);
  let neoRad = 0.58 + neoH * 0.18;
  let neoSh = exp(-(neoDist * neoDist) / max(neoRad * neoRad * 0.48, 0.04)) * clamp(1.0 - neoH * 0.18, 0.18, 1.0);
  shadowMul *= (1.0 - neoSh * 0.68);

  // Analytical soft contact shadows under up to 48 bodies (skip PLATFORM role 0)
  let maxSh = min(bodyCnt, 48u);
  for (var bi: u32 = 0u; bi < maxSh; bi = bi + 1u) {
    let bo = bi * 16u;
    let roleId = round(fBodies[bo + 11u]);
    if (roleId < 0.5) { continue; } // Skip floor platform
    let by = max(0.0, fBodies[bo + 1u]);
    if (by > 7.0) { continue; }
    let dXZ = wp.xz - vec2<f32>(fBodies[bo], fBodies[bo + 2u]);
    let hx = max(0.18, fBodies[bo + 7u]);
    let hz = max(0.18, fBodies[bo + 9u]);
    let normD = (dXZ.x * dXZ.x) / (hx * hx * 2.4 + 0.08) + (dXZ.y * dXZ.y) / (hz * hz * 2.4 + 0.08);
    if (normD < 3.6) {
      let shAmt = exp(-normD * 1.45) * clamp(1.0 - by * 0.10, 0.18, 0.85);
      shadowMul *= (1.0 - shAmt * 0.44);
    }
  }
  baseCol *= shadowMul;

  // Radial ripple rings around Neo during Bullet-Time (emerald) & Rewind (cyan)
  let ringDist = length(wp.xz - neoXZ);
  let btWave = pow(clamp(sin(ringDist * 2.6 - wallT * 3.8) * 0.5 + 0.5, 0.0, 1.0), 10.0);
  let btFade = exp(-ringDist * 0.085) * smoothstep(0.15, 0.85, ringDist);
  baseCol += vec3<f32>(0.16, 1.00, 0.48) * btWave * btFade * btAmt * 0.36;

  let rewWave = pow(clamp(sin(ringDist * 3.2 + wallT * 6.5) * 0.5 + 0.5, 0.0, 1.0), 10.0);
  baseCol += vec3<f32>(0.18, 0.88, 1.00) * rewWave * btFade * rewAmt * 0.46;

  // Crisp gold shockwave ring on Timeline Fork
  if (forkP > 0.01) {
    let fDist = length(wp.xz - forkXZ);
    let fRad = (1.0 - forkP) * 20.0 + 0.4;
    let fRing = exp(-abs(fDist - fRad) * 2.2) * forkP;
    baseCol += vec3<f32>(1.00, 0.82, 0.32) * fRing * 0.85;
  }

  // Expanding radial shockwave ripple rings (Shockwave [F], dash, heavy landing)
  let rings = array<vec4<f32>, 3>(uScene.swRing0, uScene.swRing1, uScene.swRing2);
  for (var ri: u32 = 0u; ri < 3u; ri = ri + 1u) {
    let rg = rings[ri];
    let prog = rg.z;
    if (prog > 0.001 && prog < 0.999) {
      let maxR = max(abs(rg.w), 1.0);
      let sDist = length(wp.xz - rg.xy);
      let sRad = prog * maxR;
      let fadeS = (1.0 - prog) * (1.0 - prog * 0.45);
      // Sharp leading shock front + shimmering inner harmonic ring
      let leadW = exp(-abs(sDist - sRad) * 3.4);
      let trailW = exp(-abs(sDist - (sRad - 0.85)) * 1.9) * 0.45 * step(0.85, sRad);
      let coreG = exp(-sDist * sDist * 0.25) * (1.0 - prog) * 0.35;
      let rTint = select(vec3<f32>(0.22, 1.00, 0.56), vec3<f32>(0.24, 0.88, 1.00), rg.w < 0.0);
      let wAmt = (leadW * 1.35 + trailW + coreG) * fadeS;
      baseCol += rTint * wAmt * (0.75 + seamAmt * 0.85);
    }
  }

  // Crisp 44m x 44m arena perimeter border glow at +-22.0m
  let edgeMax = max(abs(wp.x), abs(wp.z));
  let periBand = smoothstep(0.28, 0.0, abs(edgeMax - 22.0));
  let periOuter = smoothstep(22.0, 22.4, edgeMax);
  let periCol = mix(vec3<f32>(0.18, 0.96, 0.50), vec3<f32>(0.20, 0.86, 1.00), rewAmt * 0.75);
  baseCol += periCol * periBand * (0.65 + btAmt * 0.35);
  baseCol = mix(baseCol, baseCol * 0.38, periOuter);

  // Distance arena edge vignette
  let arenaFade = smoothstep(92.0, 36.0, length(wp.xz));
  let fogged = mtxFog(baseCol * (0.45 + 0.55 * arenaFade), camDist, btAmt, rewAmt);
  return vec4<f32>(fogged, 1.0);
}
`;

// Pass 3: Instanced beveled-box / smooth-sphere / capsule PBR rendering
const BODY_WGSL = /* wgsl */ `
${COMMON_UNIFORM_WGSL}

@group(0) @binding(1) var<storage, read> bBuf: array<f32>;
@group(1) @binding(0) var<uniform> uShapeSel: vec4<f32>; // x = shape_kind

struct BIn {
  @location(0) pLoc: vec3<f32>,
  @location(1) nLoc: vec3<f32>,
  @location(2) edgeTag: f32,
};

struct BOut {
  @builtin(position) clipPt: vec4<f32>,
  @location(0) wPos: vec3<f32>,
  @location(1) wNorm: vec3<f32>,
  @location(2) roleId: f32,
  @location(3) hlKind: f32,
  @location(4) edgeTag: f32,
  @location(5) spdVal: f32,
  @location(6) contactF: f32,
  @location(7) locPos: vec3<f32>,
};

@vertex
fn vsBody(vIn: BIn, @builtin(instance_index) instId: u32) -> BOut {
  var outV: BOut;
  let bo = instId * 16u;
  let shKind = round(bBuf[bo + 10u]);
  let roleVal = bBuf[bo + 11u];
  let hlVal = bBuf[bo + 14u];
  if (abs(shKind - uShapeSel.x) > 0.25) {
    outV.clipPt = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return outV;
  }
  // Suppress physics-proxy held katana when millimeter-locked hand katana pass is active
  if (abs(roleVal - 8.0) < 0.25 && hlVal >= 1.5 && uShapeSel.y > 0.5) {
    outV.clipPt = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return outV;
  }

  let bCenter = vec3<f32>(bBuf[bo], bBuf[bo + 1u], bBuf[bo + 2u]);
  let bQuat   = normalize(vec4<f32>(bBuf[bo + 3u], bBuf[bo + 4u], bBuf[bo + 5u], bBuf[bo + 6u]));
  let bExt    = max(vec3<f32>(bBuf[bo + 7u], bBuf[bo + 8u], bBuf[bo + 9u]), vec3<f32>(0.02));
  let scaled  = vIn.pLoc * bExt;
  let wP      = bCenter + mtxQRot(bQuat, scaled);
  let wN      = normalize(mtxQRot(bQuat, vIn.nLoc / bExt));

  outV.wPos = wP;
  outV.wNorm = wN;
  outV.roleId = roleVal;
  outV.spdVal = bBuf[bo + 12u];
  outV.contactF = bBuf[bo + 13u];
  outV.hlKind = hlVal;
  outV.edgeTag = vIn.edgeTag;
  outV.locPos = vIn.pLoc;
  outV.clipPt = uScene.viewProj * vec4<f32>(wP, 1.0);
  return outV;
}

@fragment
fn fsBody(inF: BOut) -> @location(0) vec4<f32> {
  let N = normalize(inF.wNorm);
  let camP = uScene.camTime.xyz;
  let wallT = uScene.camTime.w;
  let rewAmt = uScene.timeInfo.z;
  let btAmt = uScene.timeInfo.w;

  let vVec = camP - inF.wPos;
  let camDist = length(vVec);
  let V = vVec / max(camDist, 1e-4);
  let NdotV = clamp(dot(N, V), 0.0, 1.0);
  let fres = pow(1.0 - NdotV, 3.6);

  let ri = i32(round(inF.roleId));
  var albedo = vec3<f32>(0.18, 0.22, 0.20);
  var rough = 0.42;
  var metal = 0.20;
  var emis = vec3<f32>(0.0);

  if (ri == 0) {
    // PLATFORM: sleek dark green-veined marble slab with brushed-steel edge trim
    let vein = smoothstep(0.75, 0.98, abs(sin(inF.wPos.x * 1.1 + inF.wPos.z * 0.9 + sin(inF.wPos.z * 2.2) * 0.5)));
    albedo = mix(vec3<f32>(0.055, 0.075, 0.068), vec3<f32>(0.11, 0.20, 0.15), vein * 0.5);
    albedo = mix(albedo, vec3<f32>(0.42, 0.48, 0.46), inF.edgeTag * 0.72);
    rough = mix(0.24, 0.30, inF.edgeTag);
    metal = mix(0.18, 0.75, inF.edgeTag);
  } else if (ri == 1) {
    // PILLAR: tall brutalist fluted marble lobby pillar
    let flute = sin(inF.wPos.x * 18.0 + inF.wPos.z * 18.0) * 0.035;
    let band = smoothstep(0.88, 0.98, abs(sin(inF.wPos.y * 1.8)));
    albedo = mix(vec3<f32>(0.11, 0.145, 0.132) + flute, vec3<f32>(0.05, 0.07, 0.065), band * 0.55);
    albedo = mix(albedo, vec3<f32>(0.24, 0.36, 0.29), inF.edgeTag * 0.35);
    rough = 0.26;
    metal = 0.15;
    emis = vec3<f32>(0.02, 0.14, 0.08) * (0.25 + btAmt * 0.35) * (1.0 - NdotV);
  } else if (ri == 2) {
    // CRATE: tactical obsidian cargo crate with crisp emerald accent frame
    albedo = mix(vec3<f32>(0.08, 0.10, 0.11), vec3<f32>(0.18, 0.24, 0.22), inF.edgeTag * 0.8);
    rough = 0.36;
    metal = 0.62;
    emis = vec3<f32>(0.09, 0.88, 0.45) * inF.edgeTag * 0.36;
  } else if (ri == 3) {
    // METAL_ORB: gleaming chrome/gunmetal kinetic sphere reflecting Matrix bay
    albedo = vec3<f32>(0.72, 0.84, 0.78);
    rough = 0.10;
    metal = 0.96;
    let rDir = reflect(-V, N);
    let rStripe = smoothstep(0.55, 0.96, sin(rDir.x * 14.0 + rDir.y * 4.0 + wallT * 0.3));
    emis = mix(vec3<f32>(0.06, 0.48, 0.26), vec3<f32>(0.08, 0.42, 0.62), rewAmt) * rStripe * (0.35 + fres * 0.45);
  } else if (ri == 4) {
    // TOWER_BLOCK: destructible concrete / frosted-glass lobby block
    let seamG = smoothstep(0.84, 0.97, max(abs(inF.locPos.x), max(abs(inF.locPos.y), abs(inF.locPos.z))));
    albedo = mix(vec3<f32>(0.24, 0.32, 0.30), vec3<f32>(0.42, 0.56, 0.50), seamG * 0.5);
    rough = mix(0.28, 0.52, seamG);
    metal = mix(0.38, 0.12, seamG);
    emis = vec3<f32>(0.04, 0.28, 0.16) * inF.edgeTag * (0.28 + btAmt * 0.35);
  } else if (ri == 5) {
    // BULLET_ORB: molten brass-gold core with bright emerald shock halo
    let pulse = 0.85 + 0.15 * sin(wallT * 18.0);
    albedo = vec3<f32>(1.00, 0.78, 0.28);
    rough = 0.14;
    metal = 0.95;
    emis = vec3<f32>(1.00, 0.68, 0.16) * 0.95 * pulse
         + mix(vec3<f32>(0.20, 1.00, 0.52), vec3<f32>(0.24, 0.88, 1.00), rewAmt) * fres * 1.45;
  } else if (ri == 6) {
    // ROLE_LADDER: brushed steel side rails (edgeTag ~0) + glowing emerald rungs (edgeTag ~1)
    let isRung = inF.edgeTag > 0.5;
    albedo = select(vec3<f32>(0.24, 0.28, 0.30), vec3<f32>(0.18, 0.56, 0.36), isRung);
    rough = select(0.24, 0.18, isRung);
    metal = select(0.92, 0.68, isRung);
    let rungPulse = 0.78 + 0.22 * sin(wallT * 4.5 + inF.wPos.y * 2.2);
    let rungTint = mix(vec3<f32>(0.18, 1.00, 0.54), vec3<f32>(0.22, 0.88, 1.00), rewAmt * 0.75);
    emis = select(vec3<f32>(0.02, 0.10, 0.06) * fres, rungTint * 0.82 * rungPulse, isRung);
  } else if (ri == 7) {
    // ROLE_WALL: crisp dark concrete + subtle emerald parkour stripe
    let panelGrid = smoothstep(0.90, 0.98, abs(sin(inF.wPos.x * 1.4))) + smoothstep(0.90, 0.98, abs(sin(inF.wPos.y * 1.2)));
    albedo = mix(vec3<f32>(0.072, 0.092, 0.088), vec3<f32>(0.045, 0.060, 0.056), clamp(panelGrid, 0.0, 1.0) * 0.45);
    albedo = mix(albedo, vec3<f32>(0.20, 0.28, 0.24), inF.edgeTag * 0.45);
    rough = 0.54;
    metal = 0.16;
    let stripe = smoothstep(0.11, 0.0, abs(inF.wPos.y - 2.0)) * 0.75
               + smoothstep(0.05, 0.0, abs(inF.wPos.y - 2.28)) * 0.45;
    let topCap = smoothstep(0.86, 0.96, inF.locPos.y);
    let wTint = mix(vec3<f32>(0.14, 0.96, 0.48), vec3<f32>(0.18, 0.84, 1.00), rewAmt * 0.7);
    emis = wTint * (stripe * (0.48 + btAmt * 0.35) + topCap * 0.24 + inF.edgeTag * 0.16);
  } else if (ri == 8) {
    // ROLE_KATANA: 0=tsuka hilt wrap, 1=gold/bronze tsuba guard & habaki, 2=Damascus high-carbon steel blade
    if (inF.edgeTag < 0.5) {
      let wrapPat = smoothstep(0.35, 0.85, abs(sin(inF.locPos.z * 58.0 + inF.locPos.y * 12.0))
                                         * abs(sin(inF.locPos.z * 58.0 - inF.locPos.y * 12.0)));
      albedo = mix(vec3<f32>(0.032, 0.030, 0.036), vec3<f32>(0.088, 0.082, 0.095), wrapPat);
      rough = 0.72;
      metal = 0.12;
    } else if (inF.edgeTag < 1.5) {
      albedo = vec3<f32>(0.76, 0.58, 0.24);
      rough = 0.24;
      metal = 0.92;
      emis = vec3<f32>(0.24, 0.16, 0.04) * fres * 0.45;
    } else {
      let damascus = sin(inF.locPos.z * 46.0 + sin(inF.locPos.y * 28.0) * 1.4) * 0.5 + 0.5;
      let bladeEdge = smoothstep(0.08, 0.36, -inF.locPos.y + inF.locPos.z * 0.22);
      albedo = mix(vec3<f32>(0.68, 0.74, 0.78), vec3<f32>(0.94, 0.98, 1.00), damascus * 0.35 + bladeEdge * 0.45);
      rough = 0.07;
      metal = 0.98;
      let spdGlint = clamp(inF.spdVal * 0.08, 0.0, 1.0);
      let glintCol = mix(vec3<f32>(0.68, 1.00, 0.86), vec3<f32>(0.64, 0.92, 1.00), rewAmt);
      emis = glintCol * fres * (0.34 + btAmt * 0.55 + spdGlint * 0.95);
    }
  } else if (ri == 9) {
    // ROLE_SEVERED_LIMB: dark obsidian Agent armor with glowing cauterized crimson cut highlight
    let endMask = smoothstep(0.68, 0.98, abs(inF.locPos.y));
    let capPulse = 0.78 + 0.22 * sin(wallT * 8.5 + inF.wPos.x * 4.0);
    albedo = mix(vec3<f32>(0.026, 0.024, 0.028), vec3<f32>(0.18, 0.032, 0.038), endMask);
    rough = mix(0.32, 0.55, endMask);
    metal = mix(0.68, 0.14, endMask);
    emis = vec3<f32>(2.15, 0.18, 0.08) * endMask * capPulse * 0.85
         + vec3<f32>(0.78, 0.08, 0.10) * fres * 0.55;
  }

  // PBR key + cool emerald fill + back rim lighting
  let keyD = normalize(vec3<f32>(0.36, 0.86, 0.36));
  let fillD = normalize(vec3<f32>(-0.65, 0.32, -0.68));
  let keyCol = mix(vec3<f32>(0.88, 1.00, 0.92), vec3<f32>(0.76, 0.92, 1.00), rewAmt * 0.7);
  let fillCol = mix(vec3<f32>(0.18, 0.58, 0.34), vec3<f32>(0.18, 0.44, 0.68), rewAmt * 0.7);

  let diffK = max(dot(N, keyD), 0.0);
  let diffF = max(dot(N, fillD), 0.0);
  let hemi = N.y * 0.5 + 0.5;
  let ambCol = mix(vec3<f32>(0.03, 0.08, 0.05), vec3<f32>(0.10, 0.26, 0.17), hemi);

  let hK = normalize(keyD + V);
  let specPow = mix(96.0, 12.0, rough);
  let specK = pow(max(dot(N, hK), 0.0), specPow) * mix(0.28, 1.15, metal);
  let f0 = mix(vec3<f32>(0.04), albedo, metal);
  let specCol = f0 + (vec3<f32>(1.0) - f0) * fres;

  var lit = albedo * (1.0 - metal * 0.65) * (ambCol + keyCol * diffK * 0.95 + fillCol * diffF * 0.45)
          + keyCol * specCol * specK * 0.75
          + fillCol * fres * 0.42
          + emis;

  // High-speed kinetic edge glint
  let spdAmt = clamp(inF.spdVal * 0.06, 0.0, 1.0);
  if (spdAmt > 0.1 && ri != 5) {
    lit += vec3<f32>(0.16, 0.95, 0.55) * fres * spdAmt * 0.45;
  }

  // Highlight rim: 1=aimed (cyan-emerald), 2=held_by_neo (pulsing neon emerald!)
  if (inF.hlKind > 1.5) {
    let hp = 0.78 + 0.22 * sin(wallT * 10.0);
    lit += vec3<f32>(0.22, 1.00, 0.56) * (fres * 1.4 + inF.edgeTag * 0.55) * hp;
  } else if (inF.hlKind > 0.5) {
    lit += vec3<f32>(0.22, 0.96, 0.88) * (fres * 0.95 + inF.edgeTag * 0.35);
  }

  return vec4<f32>(mtxFog(lit, camDist, btAmt, rewAmt), 1.0);
}
`;

// Shared articulated Neo vertex transform function (reused for live Neo & holographic Ghost Neo!)
const NEO_ANIM_WGSL = /* wgsl */ `
fn rotX3(v: vec3<f32>, ang: f32) -> vec3<f32> {
  let c = cos(ang);
  let s = sin(ang);
  return vec3<f32>(v.x, v.y * c - v.z * s, v.y * s + v.z * c);
}

fn rotZ3(v: vec3<f32>, ang: f32) -> vec3<f32> {
  let c = cos(ang);
  let s = sin(ang);
  return vec3<f32>(v.x * c - v.y * s, v.x * s + v.y * c, v.z);
}

fn rotY3(v: vec3<f32>, ang: f32) -> vec3<f32> {
  let c = cos(ang);
  let s = sin(ang);
  return vec3<f32>(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

struct NeoPoseOut {
  wPos: vec3<f32>,
  wNorm: vec3<f32>,
};

fn animateNeoVert(
  pIn: vec3<f32>,
  nIn: vec3<f32>,
  partId: f32,
  rootPos: vec3<f32>,
  yawAng: f32,
  animPh: f32,
  groundF: f32,
  spdNorm: f32,
  jumpT: f32,
  holdF: f32,
  leanBk: f32,
  bodyPitch: f32,
  bodyRoll: f32,
  bodySpin: f32,
  dropY: f32,
) -> NeoPoseOut {
  var lp = pIn;
  var ln = nIn;
  let pid = i32(round(partId));
  let airF = 1.0 - clamp(groundF, 0.0, 1.0);
  let stride = sin(animPh) * clamp(spdNorm, 0.0, 1.2) * (1.0 - airF * 0.7);

  // Arms & legs articulate from pivots before torso lean (Neo faces -Z; +rotX swings lower limbs forward toward -Z)
  if (pid == 8 || pid == 9) {
    let shP = vec3<f32>(-0.245, 1.43, 0.0);
    let swing = -stride * 0.72 - airF * 0.35;
    lp = shP + rotX3(lp - shP, swing);
    ln = rotX3(ln, swing);
    if (pid == 9) {
      let elbP = vec3<f32>(-0.255, 1.14, 0.0);
      let bend = 0.22 + max(0.0, -stride) * 0.55 + airF * 0.45;
      lp = elbP + rotX3(lp - elbP, bend);
      ln = rotX3(ln, bend);
    }
  } else if (pid == 10 || pid == 11 || pid == 17) {
    if (pid == 17) {
      if (holdF < 0.5) {
        lp = vec3<f32>(0.0, -10.0, 0.0);
      } else {
        // Subtle telekinetic palm orb pulse
        let hC = vec3<f32>(0.265, 0.82, -0.095);
        lp = hC + (lp - hC) * (0.92 + 0.14 * sin(animPh * 2.0 + 1.0));
      }
    }
    let shP = vec3<f32>(0.245, 1.43, 0.0);
    let armSwing = mix(stride * 0.72 - airF * 0.30, 1.48, clamp(holdF, 0.0, 1.0));
    lp = shP + rotX3(lp - shP, armSwing);
    ln = rotX3(ln, armSwing);
    if (pid == 11 && holdF < 0.5) {
      let elbP = vec3<f32>(0.255, 1.14, 0.0);
      let bend = 0.22 + max(0.0, stride) * 0.55;
      lp = elbP + rotX3(lp - elbP, bend);
      ln = rotX3(ln, bend);
    }
  } else if (pid == 12 || pid == 13) {
    let hipP = vec3<f32>(-0.098, 0.89, 0.0);
    let legA = stride * 0.75 + airF * (0.42 + clamp(jumpT, 0.0, 1.0) * 0.25);
    lp = hipP + rotX3(lp - hipP, legA);
    ln = rotX3(ln, legA);
    if (pid == 13) {
      let knP = vec3<f32>(-0.098, 0.48, 0.0);
      let knB = -max(0.0, stride) * 0.85 - airF * 0.68;
      lp = knP + rotX3(lp - knP, knB);
      ln = rotX3(ln, knB);
    }
  } else if (pid == 14 || pid == 15) {
    let hipP = vec3<f32>(0.098, 0.89, 0.0);
    let legA = -stride * 0.75 + airF * (-0.18 + clamp(jumpT, 0.0, 1.0) * 0.15);
    lp = hipP + rotX3(lp - hipP, legA);
    ln = rotX3(ln, legA);
    if (pid == 15) {
      let knP = vec3<f32>(0.098, 0.48, 0.0);
      let knB = -max(0.0, -stride) * 0.85 - airF * 0.52;
      lp = knP + rotX3(lp - knP, knB);
      ln = rotX3(ln, knB);
    }
  }

  // Iconic Bullet-Time dodge lean-back for upper body (waist hinge y=0.98)
  if (pid <= 3 || (pid >= 8 && pid <= 11) || pid == 16 || pid == 17) {
    let hingeP = vec3<f32>(0.0, 0.98, 0.0);
    let leanAng = clamp(leanBk, 0.0, 1.15) * 0.68; // positive rotates top backward (+Z)
    if (leanAng > 0.001) {
      lp = hingeP + rotX3(lp - hingeP, leanAng);
      ln = rotX3(ln, leanAng);
    }
    // Slight athletic sprint forward lean
    if (spdNorm > 0.05 && leanAng < 0.1) {
      let fLean = -clamp(spdNorm, 0.0, 1.0) * 0.11;
      lp = hingeP + rotX3(lp - hingeP, fLean);
      ln = rotX3(ln, fLean);
    }
  }

  // Subtle vertical running bob
  let bob = abs(sin(animPh)) * 0.028 * clamp(spdNorm, 0.0, 1.0) * (1.0 - airF);
  lp.y += bob;

  // Whole-body acrobatic rotation around center of mass (procedural fallback faces -Z)
  let comP = vec3<f32>(0.0, 0.92, 0.0);
  var ap = lp - comP;
  var an = ln;
  if (abs(bodySpin) > 0.0005) {
    ap = rotY3(ap, bodySpin);
    an = rotY3(an, bodySpin);
  }
  if (abs(bodyPitch) > 0.0005) {
    ap = rotX3(ap, -bodyPitch);
    an = rotX3(an, -bodyPitch);
  }
  if (abs(bodyRoll) > 0.0005) {
    ap = rotZ3(ap, -bodyRoll);
    an = rotZ3(an, -bodyRoll);
  }
  lp = comP + ap;
  lp.y += dropY;
  ln = an;

  // Rotate around world Y by player yaw (+PI so legacy -Z mesh matches forward=(sin(yaw),0,cos(yaw)))
  let alignedYaw = yawAng + 3.14159265;
  var outP: NeoPoseOut;
  outP.wPos = rootPos + rotY3(lp, alignedYaw);
  outP.wNorm = normalize(rotY3(ln, alignedYaw));
  return outP;
}
`;

// Pass 4: Live Neo articulated PBR shader (procedural fallback)
const NEO_WGSL = /* wgsl */ `
${COMMON_UNIFORM_WGSL}
${NEO_ANIM_WGSL}

@group(0) @binding(1) var<storage, read> nPlayer: array<f32>;

struct NIn {
  @location(0) pLoc: vec3<f32>,
  @location(1) nLoc: vec3<f32>,
  @location(2) partId: f32,
};

struct NOut {
  @builtin(position) clipPt: vec4<f32>,
  @location(0) wPos: vec3<f32>,
  @location(1) wNorm: vec3<f32>,
  @location(2) partId: f32,
  @location(3) holdF: f32,
};

@vertex
fn vsNeo(vIn: NIn) -> NOut {
  var outV: NOut;
  let py = nPlayer[1] - uScene.neoAdjust.x;
  let rootP = vec3<f32>(nPlayer[0], py, nPlayer[2]);
  let yawAng = nPlayer[6];
  let animPh = nPlayer[8];
  let groundF = nPlayer[9];
  let spdNorm = nPlayer[10];
  let jumpT = nPlayer[11];
  let holdF = nPlayer[12];
  let leanBk = nPlayer[14];

  let posed = animateNeoVert(
    vIn.pLoc, vIn.nLoc, vIn.partId,
    rootP, yawAng, animPh, groundF, spdNorm, jumpT, holdF, leanBk, 0.0, 0.0, 0.0, 0.0,
  );
  outV.wPos = posed.wPos;
  outV.wNorm = posed.wNorm;
  outV.partId = vIn.partId;
  outV.holdF = holdF;
  outV.clipPt = uScene.viewProj * vec4<f32>(posed.wPos, 1.0);
  return outV;
}

@fragment
fn fsNeo(inF: NOut) -> @location(0) vec4<f32> {
  let N = normalize(inF.wNorm);
  let camP = uScene.camTime.xyz;
  let wallT = uScene.camTime.w;
  let rewAmt = uScene.timeInfo.z;
  let btAmt = uScene.timeInfo.w;
  let boostF = uScene.fxInfo.w;

  let vVec = camP - inF.wPos;
  let camDist = length(vVec);
  let V = vVec / max(camDist, 1e-4);
  let NdotV = clamp(dot(N, V), 0.0, 1.0);
  let fres = pow(1.0 - NdotV, 3.2);

  let pid = i32(round(inF.partId));
  // Telekinetic emerald palm orb
  if (pid == 17) {
    let pulse = 0.8 + 0.2 * sin(wallT * 14.0);
    return vec4<f32>(vec3<f32>(0.24, 1.00, 0.56) * (1.2 + fres) * pulse, 1.0);
  }

  var albedo = vec3<f32>(0.025, 0.028, 0.032); // Matte obsidian tactical suit
  var rough = 0.42;
  var metal = 0.12;
  var emis = vec3<f32>(0.0);

  if (pid == 0) {
    // Warm fair skin
    albedo = vec3<f32>(0.78, 0.62, 0.52);
    rough = 0.58;
    metal = 0.0;
  } else if (pid == 1) {
    // Slick dark hair
    albedo = vec3<f32>(0.02, 0.022, 0.026);
    rough = 0.26;
    metal = 0.15;
  } else if (pid == 2) {
    // Iconic narrow obsidian sunglasses with crisp emerald reflection glint!
    albedo = vec3<f32>(0.01, 0.015, 0.015);
    rough = 0.06;
    metal = 0.98;
    emis = vec3<f32>(0.18, 0.95, 0.52) * (0.25 + fres * 0.95);
  } else if (pid == 16) {
    // Subtle dark titanium tie / belt accent
    albedo = vec3<f32>(0.12, 0.14, 0.16);
    rough = 0.22;
    metal = 0.85;
  } else if (pid == 13 || pid == 15) {
    // Glossy boots near ground
    if (inF.wPos.y < 0.22) {
      albedo = vec3<f32>(0.018, 0.020, 0.024);
      rough = 0.14;
      metal = 0.65;
    }
  }

  let keyD = normalize(vec3<f32>(0.42, 0.82, 0.38));
  let rimD = normalize(vec3<f32>(-0.55, 0.45, -0.70));
  let diffK = max(dot(N, keyD), 0.0);
  let diffR = max(dot(N, rimD), 0.0);
  let hK = normalize(keyD + V);
  let specK = pow(max(dot(N, hK), 0.0), mix(88.0, 14.0, rough)) * mix(0.24, 1.1, metal);

  var lit = albedo * (vec3<f32>(0.14, 0.20, 0.17) + vec3<f32>(0.90, 1.00, 0.94) * diffK * 0.95)
          + vec3<f32>(0.24, 0.72, 0.44) * diffR * 0.28 * (1.0 - metal * 0.5)
          + vec3<f32>(0.72, 1.00, 0.84) * specK * (0.42 + fres * 0.58)
          + emis;

  // Crisp Matrix emerald rim silhouette (brighter in Bullet-Time or Neo Boost!)
  let rimCol = mix(vec3<f32>(0.18, 1.00, 0.52), vec3<f32>(0.22, 0.88, 1.00), rewAmt * 0.85);
  lit += rimCol * fres * (0.42 + btAmt * 0.46 + boostF * 0.34);

  // Subtle emerald spill on right forearm/palm when holding a prop
  if (inF.holdF > 0.5 && (pid == 10 || pid == 11)) {
    lit += vec3<f32>(0.20, 1.00, 0.52) * (0.28 + fres * 0.5);
  }

  return vec4<f32>(mtxFog(lit, camDist, btAmt, rewAmt), 1.0);
}
`;

// Pass 4b: GPU 4-Bone Linear Blend Skinning for GLB Neo Rig
const SKIN_NEO_WGSL = /* wgsl */ `
${COMMON_UNIFORM_WGSL}

struct SkinCharInfo {
  rootYaw: vec4<f32>,   // px, py, pz, yawAng
  stateVal: vec4<f32>,  // holdF, leanBk, dashAmt, bodyPitch
  lookInfo: vec4<f32>,  // brId, alphaVal, boostF, bodyRoll
  acroInfo: vec4<f32>,  // bodySpin, hitFlash, dropY, agentMode (0=Neo, 1=Patrol, 2=Alert, 3=Ragdoll)
};

@group(0) @binding(1) var<uniform> uJoints: array<mat4x4<f32>, 67>;
@group(0) @binding(2) var<uniform> uChar: SkinCharInfo;
@group(1) @binding(0) var<uniform> uMatSel: vec4<f32>; // x = 0 (joints), 1 (surface)

struct SkIn {
  @location(0) pLoc: vec3<f32>,
  @location(1) nLoc: vec3<f32>,
  @location(2) jIdx: vec4<u32>,
  @location(3) jWt: vec4<f32>,
};

struct SkOut {
  @builtin(position) clipPt: vec4<f32>,
  @location(0) wPos: vec3<f32>,
  @location(1) wNorm: vec3<f32>,
  @location(2) rigPos: vec3<f32>,
  @location(3) bindPos: vec3<f32>,
  @location(4) matTag: f32,
};

fn rotXAcro(v: vec3<f32>, ang: f32) -> vec3<f32> {
  let c = cos(ang);
  let s = sin(ang);
  return vec3<f32>(v.x, v.y * c - v.z * s, v.y * s + v.z * c);
}

fn rotZAcro(v: vec3<f32>, ang: f32) -> vec3<f32> {
  let c = cos(ang);
  let s = sin(ang);
  return vec3<f32>(v.x * c - v.y * s, v.x * s + v.y * c, v.z);
}

fn rotYPosZ(v: vec3<f32>, yawAng: f32) -> vec3<f32> {
  let c = cos(yawAng);
  let s = sin(yawAng);
  return vec3<f32>(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

@vertex
fn vsSkinNeo(vIn: SkIn) -> SkOut {
  var outV: SkOut;
  let ji = vIn.jIdx;
  let jw = vIn.jWt;
  let skinM = uJoints[ji.x] * jw.x
            + uJoints[ji.y] * jw.y
            + uJoints[ji.z] * jw.z
            + uJoints[ji.w] * jw.w;
  var rigP = (skinM * vec4<f32>(vIn.pLoc, 1.0)).xyz;
  let rawN = (skinM * vec4<f32>(vIn.nLoc, 0.0)).xyz;
  let rawNLen = length(rawN);
  var rigN = select(vec3<f32>(0.0, 1.0, 0.0), rawN / max(rawNLen, 1e-5), rawNLen > 1e-4);

  // Whole-body acrobatic flip/spin/bank around center of mass (0, 0.92, 0) before yaw
  let bPitch = uChar.stateVal.w;
  let bRoll = uChar.lookInfo.w;
  let bSpin = uChar.acroInfo.x;
  let dropY = uChar.acroInfo.z;
  let pivot = vec3<f32>(0.0, 0.92, 0.0);
  var ap = rigP - pivot;
  var an = rigN;
  if (abs(bSpin) > 0.0005) {
    ap = rotYPosZ(ap, bSpin);
    an = rotYPosZ(an, bSpin);
  }
  if (abs(bPitch) > 0.0005) {
    ap = rotXAcro(ap, bPitch);
    an = rotXAcro(an, bPitch);
  }
  if (abs(bRoll) > 0.0005) {
    ap = rotZAcro(ap, bRoll);
    an = rotZAcro(an, bRoll);
  }
  let posedP = pivot + ap + vec3<f32>(0.0, dropY, 0.0);
  let anLen = length(an);
  let posedN = select(vec3<f32>(0.0, 1.0, 0.0), an / max(anLen, 1e-5), anLen > 1e-4);

  let yawAng = uChar.rootYaw.w;
  let wP = uChar.rootYaw.xyz + rotYPosZ(posedP, yawAng);
  let wN = normalize(rotYPosZ(posedN, yawAng));

  outV.wPos = wP;
  outV.wNorm = wN;
  outV.rigPos = rigP;
  outV.bindPos = vIn.pLoc;
  outV.matTag = uMatSel.x;
  outV.clipPt = uScene.viewProj * vec4<f32>(wP, 1.0);
  return outV;
}

@fragment
fn fsSkinNeo(inF: SkOut) -> @location(0) vec4<f32> {
  let N = normalize(inF.wNorm);
  let camP = uScene.camTime.xyz;
  let rewAmt = uScene.timeInfo.z;
  let btAmt = uScene.timeInfo.w;
  let holdF = uChar.stateVal.x;
  let dashF = uChar.stateVal.z;
  let boostF = uChar.lookInfo.z;
  let hitFl = clamp(uChar.acroInfo.y, 0.0, 1.0);
  let agentMode = uChar.acroInfo.w;
  let isAgent = agentMode > 0.5;
  let isAlert = agentMode >= 1.5 && agentMode < 2.5;
  let isRag = agentMode >= 2.5 && agentMode < 3.5;
  let isDead = agentMode >= 3.5;

  let vVec = camP - inF.wPos;
  let camDist = length(vVec);
  let V = vVec / max(camDist, 1e-4);
  let NdotV = clamp(dot(N, V), 0.0, 1.0);
  let fres = pow(1.0 - NdotV, 3.1);

  let isSurface = inF.matTag > 0.5;
  var albedo = vec3<f32>(0.022, 0.026, 0.031);
  var rough = 0.36;
  var metal = 0.24;
  var emis = vec3<f32>(0.0);

  if (isSurface) {
    // Matte-black tailored tactical suit with subtle micro-panel shading
    let seamH = smoothstep(0.92, 0.99, abs(sin(inF.rigPos.y * 18.0)));
    let panelTex = 0.94 + 0.06 * sin(inF.rigPos.x * 36.0 + inF.rigPos.y * 22.0);
    let suitBase = select(vec3<f32>(0.020, 0.024, 0.029), select(vec3<f32>(0.026, 0.024, 0.028), vec3<f32>(0.018, 0.020, 0.024), isDead), isAgent);
    let seamBase = select(vec3<f32>(0.048, 0.062, 0.058), select(vec3<f32>(0.068, 0.042, 0.048), vec3<f32>(0.036, 0.040, 0.048), isDead), isAgent);
    albedo = suitBase * panelTex;
    albedo = mix(albedo, seamBase, seamH * 0.35);
    rough = mix(0.38, 0.24, seamH);
    metal = mix(0.22, 0.58, seamH);
    // Subtle dark obsidian sheen on boots near ground
    if (inF.rigPos.y < 0.24) {
      albedo = vec3<f32>(0.015, 0.018, 0.022);
      rough = 0.16;
      metal = 0.62;
    }
  } else {
    // M_Joints / Beta_Joints: dark anodized gunmetal joints (emerald Neo, crimson Agent, cold slate dead)
    albedo = select(vec3<f32>(0.048, 0.062, 0.060), select(vec3<f32>(0.052, 0.038, 0.042), vec3<f32>(0.034, 0.038, 0.046), isDead), isAgent);
    rough = 0.22;
    metal = 0.85;
    let neoJointEmis = mix(vec3<f32>(0.05, 0.38, 0.22), vec3<f32>(0.06, 0.32, 0.48), rewAmt * 0.85)
                     * (0.28 + fres * 0.95) * (0.65 + btAmt * 0.55 + dashF * 0.65);
    let agJointEmis = select(
      vec3<f32>(0.42, 0.05, 0.07) * (0.28 + fres * 0.95) * select(0.70, 1.15, isAlert),
      vec3<f32>(0.03, 0.04, 0.06) * fres,
      isDead,
    );
    emis = select(neoJointEmis, agJointEmis, isAgent);
  }

  // Exact UAL Head bind-pose glowing crimson eyes for live enemy Agents (OFF when dead!)
  if (isAgent && !isDead && inF.bindPos.z > 0.065) {
    let eL = length((inF.bindPos - vec3<f32>(-0.043, 1.694, 0.102)) / vec3<f32>(0.017, 0.0085, 0.045));
    let eR = length((inF.bindPos - vec3<f32>(0.043, 1.694, 0.102)) / vec3<f32>(0.017, 0.0085, 0.045));
    let eMin = min(eL, eR);
    let eyeCore = smoothstep(1.05, 0.18, eMin);
    let eyeHalo = exp(-eMin * eMin * 0.85);
    let eyePulse = select(0.92 + 0.12 * sin(uScene.camTime.w * 4.5), 1.18 + 0.34 * sin(uScene.camTime.w * 14.0), isAlert);
    let eyeCol = mix(vec3<f32>(2.4, 0.10, 0.05), vec3<f32>(3.4, 0.14, 0.08), eyeCore)
               + vec3<f32>(1.4, 0.45, 0.12) * pow(clamp(1.0 - eMin, 0.0, 1.0), 3.0);
    let ragDim = select(1.0, 0.55, isRag);
    emis += eyeCol * (eyeCore * 1.15 + eyeHalo * 0.42) * eyePulse * ragDim;
  }

  let keyD = normalize(vec3<f32>(0.42, 0.82, 0.38));
  let rimD = normalize(vec3<f32>(-0.55, 0.45, -0.70));
  let diffK = max(dot(N, keyD), 0.0);
  let diffR = max(dot(N, rimD), 0.0);
  let hK = normalize(keyD + V);
  let specK = pow(max(dot(N, hK), 0.0), mix(92.0, 14.0, rough)) * mix(0.28, 1.15, metal);

  let rimDiffTint = select(vec3<f32>(0.22, 0.68, 0.42), select(vec3<f32>(0.62, 0.16, 0.20), vec3<f32>(0.18, 0.22, 0.28), isDead), isAgent);
  var lit = albedo * (vec3<f32>(0.15, 0.22, 0.19) + vec3<f32>(0.92, 1.00, 0.95) * diffK * 0.95)
          + rimDiffTint * diffR * 0.26
          + vec3<f32>(0.76, 1.00, 0.86) * specK * (0.38 + fres * 0.62)
          + emis;

  // Rim silhouette: emerald for Neo, crimson for live Agents, cold dark slate for dead Agents
  let neoRim = mix(vec3<f32>(0.18, 1.00, 0.54), vec3<f32>(0.24, 0.88, 1.00), rewAmt * 0.85);
  let agRim = select(vec3<f32>(1.00, 0.14, 0.18), vec3<f32>(0.16, 0.20, 0.26), isDead);
  let rimGain = select(0.48 + btAmt * 0.48 + boostF * 0.32 + dashF * 0.55, select(select(0.55, 0.92, isAlert), 0.26, isDead), isAgent);
  lit += select(neoRim, agRim, isAgent) * fres * rimGain;
  lit += select(vec3<f32>(0.68, 1.00, 0.82), vec3<f32>(1.00, 0.32, 0.28), isAgent) * hitFl * (0.18 + fres * 0.72);

  // Subtle telekinetic emerald bounce on Neo's forward right-side upper limb when holding prop
  if (!isAgent && holdF > 0.2 && inF.rigPos.x < -0.10 && inF.rigPos.y > 1.12) {
    lit += vec3<f32>(0.20, 1.00, 0.52) * holdF * (0.20 + fres * 0.45);
  }

  return vec4<f32>(mtxFog(lit, camDist, btAmt, rewAmt), 1.0);
}
`;

// Pass 4c: Millimeter-locked Katana attached directly to Neo's hand_r bone
const HELD_KATANA_WGSL = /* wgsl */ `
${COMMON_UNIFORM_WGSL}

struct HeldKatanaUniform {
  modelMat: mat4x4<f32>,
};

@group(0) @binding(1) var<uniform> uKatana: HeldKatanaUniform;

struct HKIn {
  @location(0) pLoc: vec3<f32>,
  @location(1) nLoc: vec3<f32>,
  @location(2) edgeTag: f32,
};

struct HKOut {
  @builtin(position) clipPt: vec4<f32>,
  @location(0) wPos: vec3<f32>,
  @location(1) wNorm: vec3<f32>,
  @location(2) edgeTag: f32,
  @location(3) locPos: vec3<f32>,
};

@vertex
fn vsHeldKatana(vIn: HKIn) -> HKOut {
  var outV: HKOut;
  let wP4 = uKatana.modelMat * vec4<f32>(vIn.pLoc, 1.0);
  // Inverse-transpose normal transform for non-uniform scale (0.06, 0.06, 0.68)
  let c0 = uKatana.modelMat[0].xyz;
  let c1 = uKatana.modelMat[1].xyz;
  let c2 = uKatana.modelMat[2].xyz;
  let nAdj = vIn.nLoc.x * (c0 / max(dot(c0, c0), 1e-6))
           + vIn.nLoc.y * (c1 / max(dot(c1, c1), 1e-6))
           + vIn.nLoc.z * (c2 / max(dot(c2, c2), 1e-6));
  outV.wPos = wP4.xyz;
  outV.wNorm = normalize(nAdj);
  outV.edgeTag = vIn.edgeTag;
  outV.locPos = vIn.pLoc;
  outV.clipPt = uScene.viewProj * wP4;
  return outV;
}

@fragment
fn fsHeldKatana(inF: HKOut) -> @location(0) vec4<f32> {
  let N = normalize(inF.wNorm);
  let camP = uScene.camTime.xyz;
  let rewAmt = uScene.timeInfo.z;
  let btAmt = uScene.timeInfo.w;

  let vVec = camP - inF.wPos;
  let camDist = length(vVec);
  let V = vVec / max(camDist, 1e-4);
  let NdotV = clamp(dot(N, V), 0.0, 1.0);
  let fres = pow(1.0 - NdotV, 3.4);

  var albedo = vec3<f32>(0.04, 0.04, 0.045);
  var rough = 0.68;
  var metal = 0.14;
  var emis = vec3<f32>(0.0);

  if (inF.edgeTag < 0.5) {
    let wrapPat = smoothstep(0.35, 0.85, abs(sin(inF.locPos.z * 58.0 + inF.locPos.y * 12.0))
                                       * abs(sin(inF.locPos.z * 58.0 - inF.locPos.y * 12.0)));
    albedo = mix(vec3<f32>(0.032, 0.030, 0.036), vec3<f32>(0.088, 0.082, 0.095), wrapPat);
    rough = 0.72;
    metal = 0.12;
  } else if (inF.edgeTag < 1.5) {
    albedo = vec3<f32>(0.76, 0.58, 0.24);
    rough = 0.24;
    metal = 0.92;
    emis = vec3<f32>(0.28, 0.18, 0.05) * fres * 0.52;
  } else {
    let damascus = sin(inF.locPos.z * 46.0 + sin(inF.locPos.y * 28.0) * 1.4) * 0.5 + 0.5;
    let bladeEdge = smoothstep(0.08, 0.36, -inF.locPos.y + inF.locPos.z * 0.22);
    albedo = mix(vec3<f32>(0.72, 0.78, 0.82), vec3<f32>(0.96, 0.99, 1.00), damascus * 0.35 + bladeEdge * 0.45);
    rough = 0.06;
    metal = 0.98;
    let glintCol = mix(vec3<f32>(0.68, 1.00, 0.86), vec3<f32>(0.64, 0.92, 1.00), rewAmt);
    emis = glintCol * fres * (0.48 + btAmt * 0.62);
  }

  let keyD = normalize(vec3<f32>(0.36, 0.86, 0.36));
  let fillD = normalize(vec3<f32>(-0.65, 0.32, -0.68));
  let keyCol = mix(vec3<f32>(0.88, 1.00, 0.92), vec3<f32>(0.76, 0.92, 1.00), rewAmt * 0.7);
  let fillCol = mix(vec3<f32>(0.18, 0.58, 0.34), vec3<f32>(0.18, 0.44, 0.68), rewAmt * 0.7);
  let diffK = max(dot(N, keyD), 0.0);
  let diffF = max(dot(N, fillD), 0.0);
  let hK = normalize(keyD + V);
  let specPow = mix(96.0, 12.0, rough);
  let specK = pow(max(dot(N, hK), 0.0), specPow) * mix(0.28, 1.15, metal);
  let f0 = mix(vec3<f32>(0.04), albedo, metal);
  let specCol = f0 + (vec3<f32>(1.0) - f0) * fres;

  var lit = albedo * (1.0 - metal * 0.65) * (vec3<f32>(0.08, 0.18, 0.12) + keyCol * diffK * 0.95 + fillCol * diffF * 0.45)
          + keyCol * specCol * specK * 0.82
          + fillCol * fres * 0.48
          + emis;
  return vec4<f32>(mtxFog(lit, camDist, btAmt, rewAmt), 1.0);
}
`;

// Pass 5c: GPU-Skinned Holographic Scanline Ghost Neo(s)
const GHOST_SKIN_NEO_WGSL = /* wgsl */ `
${COMMON_UNIFORM_WGSL}

struct GSkinInfo {
  rootYaw: vec4<f32>,   // px, py, pz, yawAng
  stateVal: vec4<f32>,  // holdF, leanBk, dashAmt, bodyPitch
  lookInfo: vec4<f32>,  // brId, alphaVal, boostF, bodyRoll
  acroInfo: vec4<f32>,  // bodySpin, hitFlash, dropY, unused
};

@group(0) @binding(1) var<uniform> uGJoints: array<mat4x4<f32>, 67>;
@group(0) @binding(2) var<uniform> uGChar: GSkinInfo;
@group(1) @binding(0) var<uniform> uGMatSel: vec4<f32>;

struct GSkIn {
  @location(0) pLoc: vec3<f32>,
  @location(1) nLoc: vec3<f32>,
  @location(2) jIdx: vec4<u32>,
  @location(3) jWt: vec4<f32>,
};

struct GSkOut {
  @builtin(position) clipPt: vec4<f32>,
  @location(0) wPos: vec3<f32>,
  @location(1) wNorm: vec3<f32>,
  @location(2) brTint: vec3<f32>,
  @location(3) alVal: f32,
  @location(4) matTag: f32,
  @location(5) fxBoost: f32,
};

fn gRotXAcro(v: vec3<f32>, ang: f32) -> vec3<f32> {
  let c = cos(ang);
  let s = sin(ang);
  return vec3<f32>(v.x, v.y * c - v.z * s, v.y * s + v.z * c);
}

fn gRotZAcro(v: vec3<f32>, ang: f32) -> vec3<f32> {
  let c = cos(ang);
  let s = sin(ang);
  return vec3<f32>(v.x * c - v.y * s, v.x * s + v.y * c, v.z);
}

fn gRotYPosZ(v: vec3<f32>, yawAng: f32) -> vec3<f32> {
  let c = cos(yawAng);
  let s = sin(yawAng);
  return vec3<f32>(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

@vertex
fn vsGhostSkinNeo(vIn: GSkIn) -> GSkOut {
  var outV: GSkOut;
  let al = uGChar.lookInfo.y;
  if (al <= 0.01) {
    outV.clipPt = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return outV;
  }
  let ji = vIn.jIdx;
  let jw = vIn.jWt;
  let skinM = uGJoints[ji.x] * jw.x
            + uGJoints[ji.y] * jw.y
            + uGJoints[ji.z] * jw.z
            + uGJoints[ji.w] * jw.w;
  let rigP = (skinM * vec4<f32>(vIn.pLoc, 1.0)).xyz;
  let gRawN = (skinM * vec4<f32>(vIn.nLoc, 0.0)).xyz;
  let gRawNLen = length(gRawN);
  let rigN = select(vec3<f32>(0.0, 1.0, 0.0), gRawN / max(gRawNLen, 1e-5), gRawNLen > 1e-4);

  // Whole-body acrobatic flip/spin/bank around center of mass (0, 0.92, 0) before yaw
  let bPitch = uGChar.stateVal.w;
  let bRoll = uGChar.lookInfo.w;
  let bSpin = uGChar.acroInfo.x;
  let dropY = uGChar.acroInfo.z;
  let pivot = vec3<f32>(0.0, 0.92, 0.0);
  var ap = rigP - pivot;
  var an = rigN;
  if (abs(bSpin) > 0.0005) {
    ap = gRotYPosZ(ap, bSpin);
    an = gRotYPosZ(an, bSpin);
  }
  if (abs(bPitch) > 0.0005) {
    ap = gRotXAcro(ap, bPitch);
    an = gRotXAcro(an, bPitch);
  }
  if (abs(bRoll) > 0.0005) {
    ap = gRotZAcro(ap, bRoll);
    an = gRotZAcro(an, bRoll);
  }
  let posedP = pivot + ap + vec3<f32>(0.0, dropY, 0.0);
  let posedN = normalize(an);

  let yawAng = uGChar.rootYaw.w;
  let wP = uGChar.rootYaw.xyz + gRotYPosZ(posedP, yawAng);
  let wN = normalize(gRotYPosZ(posedN, yawAng));

  outV.wPos = wP;
  outV.wNorm = wN;
  outV.brTint = mtxBranchTint(uGChar.lookInfo.x);
  outV.alVal = clamp(al, 0.0, 1.0);
  outV.matTag = uGMatSel.x;
  outV.fxBoost = clamp(uGChar.acroInfo.y, 0.0, 1.0);
  outV.clipPt = uScene.viewProj * vec4<f32>(wP, 1.0);
  return outV;
}

@fragment
fn fsGhostSkinNeo(inF: GSkOut) -> @location(0) vec4<f32> {
  let N = normalize(inF.wNorm);
  let V = normalize(uScene.camTime.xyz - inF.wPos);
  let wallT = uScene.camTime.w;
  let rewAmt = uScene.timeInfo.z;
  let fres = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 1.85);
  let scanSpd = mix(11.0, -22.0, rewAmt);
  let scan = 0.48 + 0.52 * sin(inF.wPos.y * mix(56.0, 72.0, rewAmt) - wallT * scanSpd);
  let flicker = 0.90 + 0.10 * sin(wallT * 26.0 + inF.wPos.y * 7.5);
  let jointBoost = select(1.48, 1.0, inF.matTag > 0.5);
  let rewGain = 1.0 + rewAmt * 0.48 + inF.fxBoost * 0.55;
  let baseGlow = inF.brTint * (0.50 + fres * 1.72) * scan * flicker * jointBoost * rewGain;
  let hitTint = vec3<f32>(0.90, 1.00, 0.96) * inF.fxBoost * (0.16 + fres * 0.65);
  let alphaOut = clamp((0.24 + fres * 0.64) * inF.alVal * (0.72 + 0.28 * scan) * (1.0 + rewAmt * 0.22), 0.0, 0.94);
  return vec4<f32>(baseGlow + hitTint, alphaOut);
}
`;

// Pass 5a: Parallel-timeline Holographic Scanline Ghost Neo(s) (procedural fallback)
const GHOST_NEO_WGSL = /* wgsl */ `
${COMMON_UNIFORM_WGSL}
${NEO_ANIM_WGSL}

@group(0) @binding(1) var<storage, read> gpBuf: array<f32>;

struct GNIn {
  @location(0) pLoc: vec3<f32>,
  @location(1) nLoc: vec3<f32>,
  @location(2) partId: f32,
};

struct GNOut {
  @builtin(position) clipPt: vec4<f32>,
  @location(0) wPos: vec3<f32>,
  @location(1) wNorm: vec3<f32>,
  @location(2) brTint: vec3<f32>,
  @location(3) alVal: f32,
};

@vertex
fn vsGhostNeo(vIn: GNIn, @builtin(instance_index) instId: u32) -> GNOut {
  var outV: GNOut;
  let go = instId * 16u;
  let actFlag = gpBuf[go + 14u];
  let al = gpBuf[go + 13u];
  if (actFlag < 0.5 || al <= 0.01) {
    outV.clipPt = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return outV;
  }

  let py = gpBuf[go + 1u] - uScene.neoAdjust.x;
  let posed = animateNeoVert(
    vIn.pLoc, vIn.nLoc, vIn.partId,
    vec3<f32>(gpBuf[go], py, gpBuf[go + 2u]),
    gpBuf[go + 6u], gpBuf[go + 7u], gpBuf[go + 8u],
    gpBuf[go + 9u], 0.0, gpBuf[go + 10u], gpBuf[go + 11u], 0.0, 0.0, 0.0, 0.0,
  );
  outV.wPos = posed.wPos;
  outV.wNorm = posed.wNorm;
  outV.brTint = mtxBranchTint(gpBuf[go + 12u]);
  outV.alVal = clamp(al, 0.0, 1.0);
  outV.clipPt = uScene.viewProj * vec4<f32>(posed.wPos, 1.0);
  return outV;
}

@fragment
fn fsGhostNeo(inF: GNOut) -> @location(0) vec4<f32> {
  let N = normalize(inF.wNorm);
  let V = normalize(uScene.camTime.xyz - inF.wPos);
  let wallT = uScene.camTime.w;
  let rewAmt = uScene.timeInfo.z;
  let fres = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 1.95);

  // Crisp holographic horizontal scanlines + subtle branch shimmer (boosted on rewind)
  let scanSpd = mix(10.0, -20.0, rewAmt);
  let scan = 0.52 + 0.48 * sin(inF.wPos.y * 58.0 - wallT * scanSpd);
  let flicker = 0.90 + 0.10 * sin(wallT * 24.0 + inF.wPos.y * 6.0);
  let rewGain = 1.0 + rewAmt * 0.45;
  let holoCol = inF.brTint * (0.50 + fres * 1.58) * scan * flicker * rewGain;
  let alphaOut = clamp((0.24 + fres * 0.60) * inF.alVal * (0.74 + 0.26 * scan) * (1.0 + rewAmt * 0.20), 0.0, 0.92);
  return vec4<f32>(holoCol, alphaOut);
}
`;

// Pass 5b: Parallel-timeline Holographic Scanline Divergent Ghost Props
const GHOST_BODY_WGSL = /* wgsl */ `
${COMMON_UNIFORM_WGSL}

@group(0) @binding(1) var<storage, read> gbBuf: array<f32>;
@group(1) @binding(0) var<uniform> uGShapeSel: vec4<f32>;

struct GBIn {
  @location(0) pLoc: vec3<f32>,
  @location(1) nLoc: vec3<f32>,
  @location(2) edgeTag: f32,
};

struct GBOut {
  @builtin(position) clipPt: vec4<f32>,
  @location(0) wPos: vec3<f32>,
  @location(1) wNorm: vec3<f32>,
  @location(2) brTint: vec3<f32>,
  @location(3) alVal: f32,
  @location(4) edgeTag: f32,
};

@vertex
fn vsGhostBody(vIn: GBIn, @builtin(instance_index) instId: u32) -> GBOut {
  var outV: GBOut;
  let go = instId * 16u;
  let shKind = round(gbBuf[go + 10u]);
  let al = gbBuf[go + 13u];
  if (abs(shKind - uGShapeSel.x) > 0.25 || al <= 0.01) {
    outV.clipPt = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return outV;
  }

  let bC = vec3<f32>(gbBuf[go], gbBuf[go + 1u], gbBuf[go + 2u]);
  let bQ = normalize(vec4<f32>(gbBuf[go + 3u], gbBuf[go + 4u], gbBuf[go + 5u], gbBuf[go + 6u]));
  let bE = max(vec3<f32>(gbBuf[go + 7u], gbBuf[go + 8u], gbBuf[go + 9u]), vec3<f32>(0.02));
  let wP = bC + mtxQRot(bQ, vIn.pLoc * bE);
  let wN = normalize(mtxQRot(bQ, vIn.nLoc / bE));

  outV.wPos = wP;
  outV.wNorm = wN;
  outV.brTint = mtxBranchTint(gbBuf[go + 12u]);
  outV.alVal = clamp(al, 0.0, 1.0);
  outV.edgeTag = vIn.edgeTag;
  outV.clipPt = uScene.viewProj * vec4<f32>(wP, 1.0);
  return outV;
}

@fragment
fn fsGhostBody(inF: GBOut) -> @location(0) vec4<f32> {
  let N = normalize(inF.wNorm);
  let V = normalize(uScene.camTime.xyz - inF.wPos);
  let wallT = uScene.camTime.w;
  let rewAmt = uScene.timeInfo.z;
  let fres = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 2.2);
  let scanSpd = mix(8.0, -18.0, rewAmt);
  let scan = 0.58 + 0.42 * sin(inF.wPos.y * 44.0 - wallT * scanSpd);
  let edgeHi = inF.edgeTag * 0.78;
  let rewGain = 1.0 + rewAmt * 0.42;
  let colOut = inF.brTint * (0.40 + fres * 1.32 + edgeHi) * scan * rewGain;
  let alphaOut = clamp((0.16 + fres * 0.48 + edgeHi * 0.36) * inF.alVal * (1.0 + rewAmt * 0.18), 0.0, 0.84);
  return vec4<f32>(colOut, alphaOut);
}
`;

// Pass 6: Additive camera-facing concentric bullet-time wake ripple ribbons
const TRAIL_WGSL = /* wgsl */ `
${COMMON_UNIFORM_WGSL}

@group(0) @binding(1) var<storage, read> trBuf: array<f32>;

struct TrOut {
  @builtin(position) clipPt: vec4<f32>,
  @location(0) uvCoord: vec2<f32>, // x = 0..1 along trail (a->b), y = -1..1 across ribbon
  @location(1) kindVal: f32,
  @location(2) intenVal: f32,
};

@vertex
fn vsTrail(@builtin(vertex_index) vid: u32, @builtin(instance_index) instId: u32) -> TrOut {
  var outV: TrOut;
  let tBase = instId * 8u;
  let ptA = vec3<f32>(trBuf[tBase], trBuf[tBase + 1u], trBuf[tBase + 2u]);
  let ptB = vec3<f32>(trBuf[tBase + 3u], trBuf[tBase + 4u], trBuf[tBase + 5u]);
  let trKind = trBuf[tBase + 6u];
  let trInt = clamp(trBuf[tBase + 7u], 0.0, 1.5);

  let seg = ptB - ptA;
  let segLen = length(seg);
  if (segLen < 0.005 || trInt < 0.01) {
    outV.clipPt = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return outV;
  }

  let segD = seg / segLen;
  let midP = (ptA + ptB) * 0.5;
  let toCam = normalize(uScene.camTime.xyz - midP);
  var side = cross(segD, toCam);
  let sLen = length(side);
  side = select(vec3<f32>(0.0, 1.0, 0.0), side / max(sLen, 1e-4), sLen > 1e-3);

  // Quad triangle strip (6 verts)
  var u: f32 = 0.0;
  var v: f32 = -1.0;
  if (vid == 1u || vid == 4u) { u = 1.0; v = -1.0; }
  else if (vid == 2u || vid == 3u) { u = 0.0; v = 1.0; }
  else if (vid == 5u) { u = 1.0; v = 1.0; }

  let halfW = select(0.24, 0.14, trKind < 0.5) * (0.45 + 0.55 * (1.0 - u * 0.3));
  let baseP = mix(ptA, ptB, u);
  let wP = baseP + side * (v * halfW);

  outV.uvCoord = vec2<f32>(u, v);
  outV.kindVal = trKind;
  outV.intenVal = trInt;
  outV.clipPt = uScene.viewProj * vec4<f32>(wP, 1.0);
  return outV;
}

@fragment
fn fsTrail(inF: TrOut) -> @location(0) vec4<f32> {
  let u = inF.uvCoord.x;
  let av = abs(inF.uvCoord.y);
  let wallT = uScene.camTime.w;
  let rewAmt = uScene.timeInfo.z;
  let btAmt = uScene.timeInfo.w;

  if (inF.kindVal < 0.5) {
    // Iconic Matrix bullet concentric shimmering air-ripple wake!
    let coreBeam = exp(-av * av * 26.0) * smoothstep(0.0, 0.25, u);
    let ringWave = pow(clamp(sin(u * 28.0 - wallT * 9.0) * 0.5 + 0.5, 0.0, 1.0), 3.0);
    let shellRing = exp(-abs(av - (0.35 + 0.42 * (1.0 - u))) * 14.0) * ringWave;
    let fadeTail = smoothstep(0.0, 0.15, u) * smoothstep(1.0, 0.85, u);

    let tintA = mix(vec3<f32>(0.24, 1.00, 0.54), vec3<f32>(0.24, 0.90, 1.00), rewAmt * 0.85);
    let tintB = vec3<f32>(1.00, 0.88, 0.48);
    let colOut = tintA * (coreBeam * 0.72 + shellRing * (0.95 + btAmt * 0.55)) + tintB * coreBeam * 0.42;
    let alphaOut = clamp((coreBeam * 0.52 + shellRing * 0.65) * fadeTail * inF.intenVal, 0.0, 0.95);
    return vec4<f32>(colOut * alphaOut, alphaOut);
  } else {
    // Thrown prop kinetic slipstream ribbon
    let softCore = exp(-av * av * 7.5);
    let fadeT = smoothstep(0.0, 0.22, u) * smoothstep(1.0, 0.78, u);
    let tint = mix(vec3<f32>(0.18, 0.98, 0.60), vec3<f32>(0.22, 0.84, 1.00), rewAmt);
    let aOut = clamp(softCore * fadeT * inF.intenVal * 0.42, 0.0, 0.65);
    return vec4<f32>(tint * aOut, aOut);
  }
}
`;

// ── Renderer Class ───────────────────────────────────────────────────────────

export class MatrixWebGPURenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.device = null;
    this.context = null;
    this.format = 'bgra8unorm';
    this.sampleCount = 4;
    this.msaaTex = null;
    this.depthTex = null;
    this.width = 0;
    this.height = 0;

    this.uniformBuf = null;
    this.uniformArr = new Float32Array(UNIFORM_FLOATS);
    this.bodySlot = null;
    this.playerSlot = null;
    this.ghostPlayerSlot = null;
    this.ghostBodySlot = null;
    this.trailSlot = null;

    this.shapeBufs = [];
    this.shapeBgs = [];

    this.floorVB = null;
    this.floorVertCount = 0;
    this.boxVB = null;
    this.boxVertCount = 0;
    this.sphereVB = null;
    this.sphereVertCount = 0;
    this.capsuleVB = null;
    this.capsuleVertCount = 0;
    this.ladderVB = null;
    this.ladderVertCount = 0;
    this.katanaVB = null;
    this.katanaVertCount = 0;
    this.neoVB = null;
    this.neoVertCount = 0;

    this.skyPipe = null;
    this.floorPipe = null;
    this.bodyPipe = null;
    this.neoPipe = null;
    this.ghostNeoPipe = null;
    this.ghostBodyPipe = null;
    this.trailPipe = null;

    this.bgUniform = null;
    this.bgFloor = null;
    this.bgBodies = null;
    this.bgNeo = null;
    this.bgGhostNeo = null;
    this.bgGhostBodies = null;
    this.bgTrails = null;

    // Auto-detects whether WASM sends Neo Y as capsule center (~0.92) or feet origin (~0.0)
    this._neoFeetOffsetY = null;
    this._forkPulse = 0;
    this._forkX = 0;
    this._forkZ = 0;
    this._lastWallTime = 0;
    this._disposed = false;

    // Expanding floor shockwave ring pool
    this._shockwaves = Array.from({ length: MAX_SHOCKWAVES }, () => ({
      active: false, x: 0, z: 0, age: 0, dur: 0.72, radius: 8.5, kind: 0,
    }));
    this._swCursor = 0;

    // Optional GPU-skinned GLB rig assets (falls back cleanly to procedural Neo while loading)
    this._rigReady = false;
    this._rigPrimitives = []; // [{ vb, ib, indexCount, indexFormat, matTag }]
    this._matTagBufs = [];
    this._matTagBgs = [];
    this._neoJointBuf = null;
    this._neoCharBuf = null;
    this._ghostJointBufs = [];
    this._ghostCharBufs = [];
    this._agentJointBufs = [];
    this._agentCharBufs = [];
    this._skinNeoPipe = null;
    this._ghostSkinNeoPipe = null;
    this._bgSkinNeo = null;
    this._bgGhostSkinNeos = [];
    this._bgSkinAgents = [];
    this._bglSkinChar = null;
    this._bglMatSel = null;
    this._charScratch = new Float32Array(16);
    this._heldKatanaBuf = null;
    this._bgHeldKatana = null;
    this._heldKatanaPipe = null;
    this._hideKatanaProxyState = false;
    this._mTmpA = new Float32Array(16);
    this._mTmpB = new Float32Array(16);
    this._mTmpC = new Float32Array(16);
    this._mKatanaOut = new Float32Array(16);
  }

  triggerForkPulse(x = 0, z = 0) {
    this._forkPulse = 1.0;
    this._forkX = Number.isFinite(x) ? x : 0;
    this._forkZ = Number.isFinite(z) ? z : 0;
  }

  /**
   * Trigger an expanding floor shockwave ripple ring.
   * @param {number} x
   * @param {number} z
   * @param {number} [maxRadius]
   * @param {number} [duration]
   * @param {number} [kind] 0 = emerald shockwave, 1 = cyan dash/rewind
   */
  triggerShockwave(x = 0, z = 0, maxRadius = 8.5, duration = 0.68, kind = 0) {
    const slot = this._shockwaves[this._swCursor % MAX_SHOCKWAVES];
    this._swCursor = (this._swCursor + 1) % MAX_SHOCKWAVES;
    slot.active = true;
    slot.x = finiteOr(x, 0);
    slot.z = finiteOr(z, 0);
    slot.age = 0;
    slot.dur = Math.max(0.18, finiteOr(duration, 0.68));
    slot.radius = Math.max(1.5, finiteOr(maxRadius, 8.5));
    slot.kind = kind ? 1 : 0;
  }

  /**
   * Upload parsed GLB skinned rig into WebGPU buffers and switch Neo + Ghost Neos to 4-bone LBS.
   * @param {any} rigData Output of parseGlbRig()
   */
  setRigAsset(rigData) {
    if (!this.device || !rigData || !Array.isArray(rigData.primitives) || rigData.primitives.length === 0) {
      return false;
    }
    const dev = this.device;
    // Destroy any previous rig buffers cleanly
    for (const p of this._rigPrimitives) {
      try { p.vb?.destroy?.(); } catch {}
      try { p.ib?.destroy?.(); } catch {}
    }
    this._rigPrimitives = [];

    for (let i = 0; i < rigData.primitives.length; i++) {
      const prim = rigData.primitives[i];
      const vCount = prim.vertCount;
      // Interleave: pos(3f=12B) + norm(3f=12B) + joints(4u16=8B) + weights(4f=16B) = 48 bytes/vert
      const strideBytes = 48;
      const vBytes = new ArrayBuffer(vCount * strideBytes);
      const fv = new Float32Array(vBytes);
      const uv = new Uint16Array(vBytes);
      for (let v = 0; v < vCount; v++) {
        const fBase = v * 12;
        const uBase = v * 24;
        const p3 = v * 3;
        const j4 = v * 4;
        fv[fBase]     = prim.positions[p3];
        fv[fBase + 1] = prim.positions[p3 + 1];
        fv[fBase + 2] = prim.positions[p3 + 2];
        fv[fBase + 3] = prim.normals[p3];
        fv[fBase + 4] = prim.normals[p3 + 1];
        fv[fBase + 5] = prim.normals[p3 + 2];
        uv[uBase + 12] = prim.joints[j4];
        uv[uBase + 13] = prim.joints[j4 + 1];
        uv[uBase + 14] = prim.joints[j4 + 2];
        uv[uBase + 15] = prim.joints[j4 + 3];
        fv[fBase + 8]  = prim.weights[j4];
        fv[fBase + 9]  = prim.weights[j4 + 1];
        fv[fBase + 10] = prim.weights[j4 + 2];
        fv[fBase + 11] = prim.weights[j4 + 3];
      }

      const vb = dev.createBuffer({
        label: `mtx-skin-vb-${i}`,
        size: vBytes.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      dev.queue.writeBuffer(vb, 0, vBytes);

      const idxData = prim.indices;
      const idxByteLen = (idxData.byteLength + 3) & ~3;
      const ib = dev.createBuffer({
        label: `mtx-skin-ib-${i}`,
        size: idxByteLen,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
      dev.queue.writeBuffer(ib, 0, idxData.buffer, idxData.byteOffset, idxData.byteLength);

      this._rigPrimitives.push({
        vb,
        ib,
        indexCount: prim.indexCount,
        indexFormat: prim.indexFormat === 'uint32' ? 'uint32' : 'uint16',
        matTag: prim.matTag === 0 ? 0 : 1,
      });
    }

    // Lazily create skinning uniform buffers & bind groups once
    if (!this._neoJointBuf) {
      this._neoJointBuf = dev.createBuffer({
        label: 'mtx-neo-joints',
        size: SKIN_JOINT_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this._neoCharBuf = dev.createBuffer({
        label: 'mtx-neo-char',
        size: 64,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      this._ghostJointBufs = [];
      this._ghostCharBufs = [];
      this._bgGhostSkinNeos = [];
      for (let g = 0; g < MAX_GHOST_NEOS; g++) {
        const gjb = dev.createBuffer({
          label: `mtx-ghost-joints-${g}`,
          size: SKIN_JOINT_UNIFORM_BYTES,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        const gcb = dev.createBuffer({
          label: `mtx-ghost-char-${g}`,
          size: 64,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        this._ghostJointBufs.push(gjb);
        this._ghostCharBufs.push(gcb);
        this._bgGhostSkinNeos.push(dev.createBindGroup({
          layout: this._bglSkinChar,
          entries: [
            { binding: 0, resource: { buffer: this.uniformBuf } },
            { binding: 1, resource: { buffer: gjb } },
            { binding: 2, resource: { buffer: gcb } },
          ],
        }));
      }

      this._bgSkinNeo = dev.createBindGroup({
        layout: this._bglSkinChar,
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuf } },
          { binding: 1, resource: { buffer: this._neoJointBuf } },
          { binding: 2, resource: { buffer: this._neoCharBuf } },
        ],
      });
    }

    if (this._agentJointBufs.length === 0) {
      this._agentJointBufs = [];
      this._agentCharBufs = [];
      this._bgSkinAgents = [];
      for (let a = 0; a < MAX_AGENTS; a++) {
        const ajb = dev.createBuffer({
          label: `mtx-agent-joints-${a}`,
          size: SKIN_JOINT_UNIFORM_BYTES,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        const acb = dev.createBuffer({
          label: `mtx-agent-char-${a}`,
          size: 64,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        this._agentJointBufs.push(ajb);
        this._agentCharBufs.push(acb);
        this._bgSkinAgents.push(dev.createBindGroup({
          layout: this._bglSkinChar,
          entries: [
            { binding: 0, resource: { buffer: this.uniformBuf } },
            { binding: 1, resource: { buffer: ajb } },
            { binding: 2, resource: { buffer: acb } },
          ],
        }));
      }
    }

    this._rigReady = this._rigPrimitives.length > 0 && Boolean(this._skinNeoPipe);
    return this._rigReady;
  }

  hasRigAsset() {
    return this._rigReady;
  }

  resetCalibration() {
    this._neoFeetOffsetY = null;
    this._forkPulse = 0;
    for (const sw of this._shockwaves) sw.active = false;
  }

  async init() {
    if (!navigator.gpu) throw new Error('WebGPU is not available in this browser');
    const adapter =
      (await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })) ||
      (await navigator.gpu.requestAdapter());
    if (!adapter) throw new Error('No WebGPU adapter found');
    this.device = await adapter.requestDevice();
    this.context = this.canvas.getContext('webgpu');
    if (!this.context) throw new Error('Could not acquire WebGPU canvas context');
    this.format = navigator.gpu.getPreferredCanvasFormat();

    this.device.addEventListener?.('uncapturederror', (ev) => {
      console.error('Matrix WebGPU uncaptured error:', ev.error);
    });

    this.context.configure({
      device: this.device,
      format: this.format,
      alphaMode: 'opaque',
    });

    this.uniformBuf = this.device.createBuffer({
      label: 'mtx-uniform',
      size: UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this._heldKatanaBuf = this.device.createBuffer({
      label: 'mtx-held-katana',
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.bodySlot = makeStorageSlot(this.device, 'mtx-bodies');
    this.playerSlot = makeStorageSlot(this.device, 'mtx-player');
    this.ghostPlayerSlot = makeStorageSlot(this.device, 'mtx-ghost-players');
    this.ghostBodySlot = makeStorageSlot(this.device, 'mtx-ghost-bodies');
    this.trailSlot = makeStorageSlot(this.device, 'mtx-trails');

    // Geometry buffers
    const mkVB = (data, label) => {
      const vb = this.device.createBuffer({
        label,
        size: data.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      this.device.queue.writeBuffer(vb, 0, data);
      return vb;
    };

    const floorData = makeFloorPlane(110, 1);
    this.floorVB = mkVB(floorData, 'mtx-floor-vb');
    this.floorVertCount = floorData.length / 6;

    const boxData = makeBeveledBox(1.0, 0.085);
    this.boxVB = mkVB(boxData, 'mtx-box-vb');
    this.boxVertCount = boxData.length / 7;

    const sphData = makeSphere(22, 14);
    this.sphereVB = mkVB(sphData, 'mtx-sphere-vb');
    this.sphereVertCount = sphData.length / 7;

    const capData = makeCapsule(18, 6);
    this.capsuleVB = mkVB(capData, 'mtx-capsule-vb');
    this.capsuleVertCount = capData.length / 7;

    const ladderData = makeLadderMesh();
    this.ladderVB = mkVB(ladderData, 'mtx-ladder-vb');
    this.ladderVertCount = ladderData.length / 7;

    const katanaData = makeKatanaMesh();
    this.katanaVB = mkVB(katanaData, 'mtx-katana-vb');
    this.katanaVertCount = katanaData.length / 7;

    const neoData = makeNeoMesh();
    this.neoVB = mkVB(neoData, 'mtx-neo-vb');
    this.neoVertCount = neoData.length / 7;

    // Shape selector uniform buffers (0=box, 1=sphere, 2=capsule, 3=ladder, 4=katana)
    this.shapeBufs = [0, 1, 2, 3, 4].map((kind) => {
      const buf = this.device.createBuffer({
        label: `mtx-shape-${kind}`,
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.device.queue.writeBuffer(buf, 0, new Float32Array([kind, 0, 0, 0]));
      return buf;
    });

    // Try 4x MSAA, fall back cleanly to 1x if unsupported
    this.sampleCount = 4;
    try {
      this._createPipelines(4);
    } catch (err) {
      console.warn('Matrix WebGPU 4x MSAA failed, falling back to 1x:', err);
      this.sampleCount = 1;
      this._createPipelines(1);
    }

    this._rebuildStorageBindGroups();
    this.resize();
  }

  _createPipelines(samples) {
    const dev = this.device;
    const fmt = this.format;

    const mkMod = (code, label) => dev.createShaderModule({ label, code });
    const skyMod = mkMod(SKY_WGSL, 'mtx-sky-mod');
    const floorMod = mkMod(FLOOR_WGSL, 'mtx-floor-mod');
    const bodyMod = mkMod(BODY_WGSL, 'mtx-body-mod');
    const neoMod = mkMod(NEO_WGSL, 'mtx-neo-mod');
    const skinNeoMod = mkMod(SKIN_NEO_WGSL, 'mtx-skin-neo-mod');
    const heldKatanaMod = mkMod(HELD_KATANA_WGSL, 'mtx-held-katana-mod');
    const ghostSkinNeoMod = mkMod(GHOST_SKIN_NEO_WGSL, 'mtx-ghost-skin-neo-mod');
    const gnMod = mkMod(GHOST_NEO_WGSL, 'mtx-ghost-neo-mod');
    const gbMod = mkMod(GHOST_BODY_WGSL, 'mtx-ghost-body-mod');
    const trMod = mkMod(TRAIL_WGSL, 'mtx-trail-mod');

    const bglUniform = dev.createBindGroupLayout({
      label: 'mtx-bgl-u',
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
    });
    const bglUniform1Stor = dev.createBindGroupLayout({
      label: 'mtx-bgl-u-s1',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      ],
    });
    const bglUniform2Stor = dev.createBindGroupLayout({
      label: 'mtx-bgl-u-s2',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      ],
    });
    const bglShape = dev.createBindGroupLayout({
      label: 'mtx-bgl-shape',
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }],
    });
    const bglSkinChar = dev.createBindGroupLayout({
      label: 'mtx-bgl-skin-char',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    const bglMatSel = dev.createBindGroupLayout({
      label: 'mtx-bgl-mat-sel',
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
    });
    const bglHeldKatana = dev.createBindGroupLayout({
      label: 'mtx-bgl-held-katana',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
      ],
    });

    this._bglUniform = bglUniform;
    this._bglUniform1Stor = bglUniform1Stor;
    this._bglUniform2Stor = bglUniform2Stor;
    this._bglShape = bglShape;
    this._bglSkinChar = bglSkinChar;
    this._bglMatSel = bglMatSel;

    this.shapeBgs = this.shapeBufs.map((buf, i) =>
      dev.createBindGroup({
        label: `mtx-shape-bg-${i}`,
        layout: bglShape,
        entries: [{ binding: 0, resource: { buffer: buf } }],
      }),
    );

    if (this._matTagBufs.length === 0) {
      this._matTagBufs = [0, 1].map((tag) => {
        const b = dev.createBuffer({
          label: `mtx-mat-tag-${tag}`,
          size: 16,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        dev.queue.writeBuffer(b, 0, new Float32Array([tag, 0, 0, 0]));
        return b;
      });
    }
    this._matTagBgs = this._matTagBufs.map((buf, i) =>
      dev.createBindGroup({
        label: `mtx-mat-tag-bg-${i}`,
        layout: bglMatSel,
        entries: [{ binding: 0, resource: { buffer: buf } }],
      }),
    );

    const posNormLayout = {
      arrayStride: 24,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
      ],
    };
    const posNormTagLayout = {
      arrayStride: 28,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32' },
      ],
    };
    const skinLayout = {
      arrayStride: 48,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'uint16x4' },
        { shaderLocation: 3, offset: 32, format: 'float32x4' },
      ],
    };

    this.skyPipe = dev.createRenderPipeline({
      label: 'mtx-sky-pipe',
      layout: dev.createPipelineLayout({ bindGroupLayouts: [bglUniform] }),
      vertex: { module: skyMod, entryPoint: 'vsSky' },
      fragment: { module: skyMod, entryPoint: 'fsSky', targets: [{ format: fmt }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
      multisample: { count: samples },
    });

    this.floorPipe = dev.createRenderPipeline({
      label: 'mtx-floor-pipe',
      layout: dev.createPipelineLayout({ bindGroupLayouts: [bglUniform2Stor] }),
      vertex: { module: floorMod, entryPoint: 'vsFloor', buffers: [posNormLayout] },
      fragment: { module: floorMod, entryPoint: 'fsFloor', targets: [{ format: fmt }] },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: { count: samples },
    });

    this.bodyPipe = dev.createRenderPipeline({
      label: 'mtx-body-pipe',
      layout: dev.createPipelineLayout({ bindGroupLayouts: [bglUniform1Stor, bglShape] }),
      vertex: { module: bodyMod, entryPoint: 'vsBody', buffers: [posNormTagLayout] },
      fragment: { module: bodyMod, entryPoint: 'fsBody', targets: [{ format: fmt }] },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: { count: samples },
    });

    this.neoPipe = dev.createRenderPipeline({
      label: 'mtx-neo-pipe',
      layout: dev.createPipelineLayout({ bindGroupLayouts: [bglUniform1Stor] }),
      vertex: { module: neoMod, entryPoint: 'vsNeo', buffers: [posNormTagLayout] },
      fragment: { module: neoMod, entryPoint: 'fsNeo', targets: [{ format: fmt }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: { count: samples },
    });

    this._bgHeldKatana = dev.createBindGroup({
      label: 'mtx-held-katana-bg',
      layout: bglHeldKatana,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this._heldKatanaBuf } },
      ],
    });

    this._skinNeoPipe = dev.createRenderPipeline({
      label: 'mtx-skin-neo-pipe',
      layout: dev.createPipelineLayout({ bindGroupLayouts: [bglSkinChar, bglMatSel] }),
      vertex: { module: skinNeoMod, entryPoint: 'vsSkinNeo', buffers: [skinLayout] },
      fragment: { module: skinNeoMod, entryPoint: 'fsSkinNeo', targets: [{ format: fmt }] },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: { count: samples },
    });

    this._heldKatanaPipe = dev.createRenderPipeline({
      label: 'mtx-held-katana-pipe',
      layout: dev.createPipelineLayout({ bindGroupLayouts: [bglHeldKatana] }),
      vertex: { module: heldKatanaMod, entryPoint: 'vsHeldKatana', buffers: [posNormTagLayout] },
      fragment: { module: heldKatanaMod, entryPoint: 'fsHeldKatana', targets: [{ format: fmt }] },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: { count: samples },
    });

    this._ghostSkinNeoPipe = dev.createRenderPipeline({
      label: 'mtx-ghost-skin-neo-pipe',
      layout: dev.createPipelineLayout({ bindGroupLayouts: [bglSkinChar, bglMatSel] }),
      vertex: { module: ghostSkinNeoMod, entryPoint: 'vsGhostSkinNeo', buffers: [skinLayout] },
      fragment: { module: ghostSkinNeoMod, entryPoint: 'fsGhostSkinNeo', targets: [{ format: fmt, blend: ALPHA_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: { count: samples },
    });

    this.ghostNeoPipe = dev.createRenderPipeline({
      label: 'mtx-ghost-neo-pipe',
      layout: dev.createPipelineLayout({ bindGroupLayouts: [bglUniform1Stor] }),
      vertex: { module: gnMod, entryPoint: 'vsGhostNeo', buffers: [posNormTagLayout] },
      fragment: { module: gnMod, entryPoint: 'fsGhostNeo', targets: [{ format: fmt, blend: ALPHA_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: { count: samples },
    });

    this.ghostBodyPipe = dev.createRenderPipeline({
      label: 'mtx-ghost-body-pipe',
      layout: dev.createPipelineLayout({ bindGroupLayouts: [bglUniform1Stor, bglShape] }),
      vertex: { module: gbMod, entryPoint: 'vsGhostBody', buffers: [posNormTagLayout] },
      fragment: { module: gbMod, entryPoint: 'fsGhostBody', targets: [{ format: fmt, blend: ALPHA_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: { count: samples },
    });

    this.trailPipe = dev.createRenderPipeline({
      label: 'mtx-trail-pipe',
      layout: dev.createPipelineLayout({ bindGroupLayouts: [bglUniform1Stor] }),
      vertex: { module: trMod, entryPoint: 'vsTrail' },
      fragment: { module: trMod, entryPoint: 'fsTrail', targets: [{ format: fmt, blend: ADDITIVE_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: { count: samples },
    });
  }

  _rebuildStorageBindGroups() {
    const dev = this.device;
    const uRes = { resource: { buffer: this.uniformBuf } };
    this.bgUniform = dev.createBindGroup({
      layout: this._bglUniform,
      entries: [{ binding: 0, ...uRes }],
    });
    this.bgFloor = dev.createBindGroup({
      layout: this._bglUniform2Stor,
      entries: [
        { binding: 0, ...uRes },
        { binding: 1, resource: { buffer: this.bodySlot.buffer } },
        { binding: 2, resource: { buffer: this.playerSlot.buffer } },
      ],
    });
    this.bgBodies = dev.createBindGroup({
      layout: this._bglUniform1Stor,
      entries: [
        { binding: 0, ...uRes },
        { binding: 1, resource: { buffer: this.bodySlot.buffer } },
      ],
    });
    this.bgNeo = dev.createBindGroup({
      layout: this._bglUniform1Stor,
      entries: [
        { binding: 0, ...uRes },
        { binding: 1, resource: { buffer: this.playerSlot.buffer } },
      ],
    });
    this.bgGhostNeo = dev.createBindGroup({
      layout: this._bglUniform1Stor,
      entries: [
        { binding: 0, ...uRes },
        { binding: 1, resource: { buffer: this.ghostPlayerSlot.buffer } },
      ],
    });
    this.bgGhostBodies = dev.createBindGroup({
      layout: this._bglUniform1Stor,
      entries: [
        { binding: 0, ...uRes },
        { binding: 1, resource: { buffer: this.ghostBodySlot.buffer } },
      ],
    });
    this.bgTrails = dev.createBindGroup({
      layout: this._bglUniform1Stor,
      entries: [
        { binding: 0, ...uRes },
        { binding: 1, resource: { buffer: this.trailSlot.buffer } },
      ],
    });
  }

  resize() {
    if (!this.device || !this.canvas || this._disposed) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor((this.canvas.clientWidth || window.innerWidth) * dpr));
    const h = Math.max(1, Math.floor((this.canvas.clientHeight || window.innerHeight) * dpr));
    if (w === this.width && h === this.height && this.depthTex) return;
    this.width = w;
    this.height = h;
    this.canvas.width = w;
    this.canvas.height = h;

    if (this.msaaTex) { try { this.msaaTex.destroy(); } catch {} this.msaaTex = null; }
    if (this.depthTex) { try { this.depthTex.destroy(); } catch {} this.depthTex = null; }

    if (this.sampleCount > 1) {
      this.msaaTex = this.device.createTexture({
        label: 'mtx-msaa',
        size: [w, h],
        sampleCount: this.sampleCount,
        format: this.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
    }
    this.depthTex = this.device.createTexture({
      label: 'mtx-depth',
      size: [w, h],
      sampleCount: this.sampleCount,
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  render({
    viewProj,
    invViewProj,
    camPos,
    wallTime,
    simTime,
    timeScale,
    rewinding,
    neoBoost,
    bodies,
    bodyCount,
    player,
    ghostPlayers,
    ghostPlayerCount,
    ghostBodies,
    ghostBodyCount,
    trails,
    trailCount,
    neoPose,
    ghostPoses,
    playerAction = null,
    dashAmt = 0,
    agents = null,
    agentCount = 0,
    agentPoses = null,
    holdingKatana = false,
  }) {
    if (!this.device || !this.context || this._disposed) return;
    if (!this.depthTex) this.resize();

    const wDt = this._lastWallTime > 0 ? Math.min(0.1, Math.max(0, wallTime - this._lastWallTime)) : 0.016;
    this._lastWallTime = wallTime;
    if (this._forkPulse > 0) {
      this._forkPulse = Math.max(0, this._forkPulse - wDt * 1.15);
    }
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      const sw = this._shockwaves[i];
      if (!sw.active) continue;
      sw.age += wDt;
      if (sw.age >= sw.dur) sw.active = false;
    }

    const bCount = Math.max(0, bodyCount | 0);
    const gpCount = Math.max(0, ghostPlayerCount | 0);
    const gbCount = Math.max(0, ghostBodyCount | 0);
    const trCount = Math.max(0, trailCount | 0);

    // Auto-calibrate Neo feet-origin offset on first grounded frame
    if (player && player.length >= PLAYER_STRIDE) {
      const grounded = player[9] > 0.5;
      const py = finiteOr(player[1], 0.92);
      if (this._neoFeetOffsetY === null && grounded) {
        this._neoFeetOffsetY = py > 0.35 ? py : 0.0;
      }
    }
    const feetOffset = this._neoFeetOffsetY === null ? 0.92 : this._neoFeetOffsetY;

    const tScale = finiteOr(timeScale, 1.0);
    const rewAmt = rewinding ? 1.0 : 0.0;
    const btAmt = Math.max(0, Math.min(1, (0.65 - tScale) / 0.58));

    const ua = this.uniformArr;
    ua.set(viewProj, 0);
    ua.set(invViewProj, 16);
    ua[32] = finiteOr(camPos[0], 0);
    ua[33] = finiteOr(camPos[1], 2.2);
    ua[34] = finiteOr(camPos[2], 5.5);
    ua[35] = finiteOr(wallTime, 0);
    ua[36] = finiteOr(simTime, 0);
    ua[37] = tScale;
    ua[38] = rewAmt;
    ua[39] = btAmt;
    ua[40] = bCount;
    ua[41] = gpCount;
    ua[42] = gbCount;
    ua[43] = trCount;
    ua[44] = this._forkPulse;
    ua[45] = this._forkX;
    ua[46] = this._forkZ;
    ua[47] = neoBoost ? 1.0 : 0.0;
    ua[48] = feetOffset;
    ua[49] = Math.min(bCount, 48);
    ua[50] = finiteOr(dashAmt, 0);
    ua[51] = playerAction && playerAction.length >= 1 ? finiteOr(playerAction[0], 0) : 0;
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      const sw = this._shockwaves[i];
      const base = 52 + i * 4;
      if (sw.active) {
        ua[base]     = sw.x;
        ua[base + 1] = sw.z;
        ua[base + 2] = Math.min(1, sw.age / sw.dur);
        ua[base + 3] = sw.kind ? -sw.radius : sw.radius;
      } else {
        ua[base] = 0; ua[base + 1] = 0; ua[base + 2] = 0; ua[base + 3] = 0;
      }
    }
    this.device.queue.writeBuffer(this.uniformBuf, 0, ua.buffer, ua.byteOffset, UNIFORM_BYTES);

    // Upload GPU skinning palettes when GLB rig is loaded
    const useSkinnedNeo = this._rigReady && neoPose && neoPose.jointMatrices && player && player.length >= PLAYER_STRIDE;
    const useUAL = Boolean(useSkinnedNeo && neoPose.isUAL);
    let drawHeldKatana = false;
    if (useSkinnedNeo) {
      const jm = neoPose.jointMatrices;
      const jmBytes = Math.min(jm.byteLength, SKIN_JOINT_COUNT * 64);
      this.device.queue.writeBuffer(this._neoJointBuf, 0, jm.buffer, jm.byteOffset, jmBytes);

      const cs = this._charScratch;
      const yawAng = finiteOr(player[6], Math.PI);
      const acroKind = playerAction && playerAction.length >= 3 ? Math.round(finiteOr(playerAction[1], 0)) : 0;
      const acroProg = playerAction && playerAction.length >= 3 ? finiteOr(playerAction[2], 0) : 0;
      const wallNx = playerAction && playerAction.length >= 6 ? finiteOr(playerAction[4], 0) : 0;
      const wallNz = playerAction && playerAction.length >= 6 ? finiteOr(playerAction[5], 0) : 0;
      const hitFlash = playerAction && playerAction.length >= 8 ? finiteOr(playerAction[7], 0) : 0;
      const ragPitch = playerAction && playerAction.length >= 10 ? finiteOr(playerAction[9], 0) : 0;
      const ragRoll = playerAction && playerAction.length >= 11 ? finiteOr(playerAction[10], 0) : 0;
      const pVx = finiteOr(player[3], 0);
      const pVz = finiteOr(player[5], 0);
      const pFwdVel = pVx * Math.sin(yawAng) + pVz * Math.cos(yawAng);
      const pRightVel = pVx * -Math.cos(yawAng) + pVz * Math.sin(yawAng);
      const angles = computeAcroBodyAngles(acroKind, acroProg, wallNx, wallNz, yawAng, ragPitch, ragRoll, pFwdVel, pRightVel, useUAL);

      const rootX = finiteOr(player[0], 0);
      const rootY = finiteOr(player[1], feetOffset) - feetOffset;
      const rootZ = finiteOr(player[2], 0);

      cs[0] = rootX;
      cs[1] = rootY;
      cs[2] = rootZ;
      cs[3] = yawAng;
      cs[4] = finiteOr(player[12], 0);
      cs[5] = finiteOr(player[14], 0);
      cs[6] = finiteOr(dashAmt, 0);
      cs[7] = angles.bodyPitch;
      cs[8] = finiteOr(player[18], 0);
      cs[9] = 1.0;
      cs[10] = neoBoost ? 1.0 : 0.0;
      cs[11] = angles.bodyRoll;
      cs[12] = angles.bodySpin;
      cs[13] = Math.max(0, Math.min(1, hitFlash));
      cs[14] = angles.dropY;
      cs[15] = 0;
      this.device.queue.writeBuffer(this._neoCharBuf, 0, cs.buffer, cs.byteOffset, cs.byteLength);

      // Millimeter-locked Katana attached directly to Neo's hand_r bone
      if (holdingKatana && useUAL && neoPose.rightHandMatrix && this._heldKatanaBuf && this._heldKatanaPipe) {
        const mA = this._mTmpA;
        const mB = this._mTmpB;
        const mC = this._mTmpC;
        const mOut = this._mKatanaOut;

        // Exact match to vsSkinNeo: T(root) * RotY(yaw) * T(0, 0.92 + dropY, 0) * RotZ(roll) * RotX(pitch) * RotY(spin) * T(0, -0.92, 0)
        makeTrans(mA, rootX, rootY, rootZ);
        makeRotYPosZ(mB, yawAng);
        mulMat4Into(mC, mA, mB);
        makeTrans(mA, 0, 0.92 + angles.dropY, 0);
        mulMat4Into(mB, mC, mA);
        makeRotZ(mA, angles.bodyRoll);
        mulMat4Into(mC, mB, mA);
        makeRotX(mA, angles.bodyPitch);
        mulMat4Into(mB, mC, mA);
        makeRotYPosZ(mA, angles.bodySpin);
        mulMat4Into(mC, mB, mA);
        makeTrans(mA, 0, -0.92, 0);
        mulMat4Into(mB, mC, mA); // mB = M_worldRoot

        mulMat4Into(mC, mB, neoPose.rightHandMatrix);
        mulMat4Into(mOut, mC, KATANA_GRIP_LOCAL);
        this.device.queue.writeBuffer(this._heldKatanaBuf, 0, mOut.buffer, mOut.byteOffset, 64);
        drawHeldKatana = true;
      }
    }

    if (this._hideKatanaProxyState !== drawHeldKatana && this.shapeBufs[4]) {
      this._hideKatanaProxyState = drawHeldKatana;
      this.device.queue.writeBuffer(this.shapeBufs[4], 0, new Float32Array([4, drawHeldKatana ? 1.0 : 0.0, 0, 0]));
    }

    const aCount = Math.max(0, Math.min(MAX_AGENTS, agentCount | 0));
    const activeAgentSkins = [];
    if (this._rigReady && aCount > 0 && agents && Array.isArray(agentPoses)) {
      const lim = Math.min(aCount, agentPoses.length, this._bgSkinAgents.length);
      for (let a = 0; a < lim; a++) {
        const ao = a * AGENT_STRIDE;
        if (ao + AGENT_STRIDE > agents.length) break;
        const aPose = agentPoses[a];
        if (!aPose || !aPose.jointMatrices) continue;

        const aYaw = finiteOr(agents[ao + 6], Math.PI);
        const aAcroKind = Math.round(finiteOr(agents[ao + 10], 0));
        const aAcroProg = finiteOr(agents[ao + 11], 0);
        const aRagPitch = finiteOr(agents[ao + 12], 0);
        const aRagRoll = finiteOr(agents[ao + 13], 0);
        const rawAlert = Math.round(finiteOr(agents[ao + 14], 0));
        const alertState = rawAlert % 8;
        const isDead = alertState === ALERT_DEAD;
        const agentMode = isDead ? 4.0 : (aAcroKind === ACRO_RAGDOLL ? 3.0 : (alertState >= 1 ? 2.0 : 1.0));
        const aUseUAL = Boolean(aPose.isUAL);
        const aAngles = isDead && aUseUAL
          ? { bodyPitch: 0, bodyRoll: 0, bodySpin: 0, dropY: 0 }
          : computeAcroBodyAngles(aAcroKind, aAcroProg, 0, 0, aYaw, aRagPitch, aRagRoll, 0, 0, aUseUAL);

        const jm = aPose.jointMatrices;
        this.device.queue.writeBuffer(this._agentJointBufs[a], 0, jm.buffer, jm.byteOffset, Math.min(jm.byteLength, SKIN_JOINT_COUNT * 64));
        const cs = this._charScratch;
        cs[0] = finiteOr(agents[ao], 0);
        cs[1] = finiteOr(agents[ao + 1], feetOffset) - feetOffset;
        cs[2] = finiteOr(agents[ao + 2], 0);
        cs[3] = aYaw;
        cs[4] = 0;
        cs[5] = 0;
        cs[6] = 0;
        cs[7] = aAngles.bodyPitch;
        cs[8] = 0;
        cs[9] = 1.0;
        cs[10] = 0;
        cs[11] = aAngles.bodyRoll;
        cs[12] = aAngles.bodySpin;
        cs[13] = 0;
        cs[14] = aAngles.dropY;
        cs[15] = agentMode;
        this.device.queue.writeBuffer(this._agentCharBufs[a], 0, cs.buffer, cs.byteOffset, cs.byteLength);
        activeAgentSkins.push(a);
      }
    }

    const activeGhostSkins = [];
    if (this._rigReady && gpCount > 0 && ghostPlayers && Array.isArray(ghostPoses)) {
      const lim = Math.min(gpCount, MAX_GHOST_NEOS, ghostPoses.length);
      for (let g = 0; g < lim; g++) {
        const go = g * GHOST_PLAYER_STRIDE;
        const gPose = ghostPoses[g];
        if (!gPose || !gPose.jointMatrices) continue;
        const actFlag = ghostPlayers[go + 14];
        const rawAlpha = finiteOr(ghostPlayers[go + 13], 0.6);
        if (actFlag < 0.5 && !rewinding) continue;
        // Keep all active forks clearly visible, boosted during rewind
        const alpha = rewinding
          ? Math.max(rawAlpha, 0.66)
          : Math.max(rawAlpha, 0.36);

        const gYaw = finiteOr(ghostPlayers[go + 6], Math.PI);
        const gAcro = decodeGhostAcro(ghostPlayers[go + 15]);
        const gVx = finiteOr(ghostPlayers[go + 3], 0);
        const gVz = finiteOr(ghostPlayers[go + 5], 0);
        const gFwdVel = gVx * Math.sin(gYaw) + gVz * Math.cos(gYaw);
        const gRightVel = gVx * -Math.cos(gYaw) + gVz * Math.sin(gYaw);
        const gAngles = computeAcroBodyAngles(gAcro.acroKind, gAcro.acroProg, 0, 0, gYaw, 0, 0, gFwdVel, gRightVel, Boolean(gPose.isUAL));
        const gSpd = Math.hypot(gVx, gVz);
        const gFx = (gAcro.acroKind === ACRO_WALL_FLIP || gSpd > 6.5)
          ? 1.0
          : Math.min(1.0, Math.max(0, (gSpd - 3.6) / 4.2) * 0.6);

        const jm = gPose.jointMatrices;
        this.device.queue.writeBuffer(this._ghostJointBufs[g], 0, jm.buffer, jm.byteOffset, Math.min(jm.byteLength, SKIN_JOINT_COUNT * 64));
        const cs = this._charScratch;
        cs[0] = finiteOr(ghostPlayers[go], 0);
        cs[1] = finiteOr(ghostPlayers[go + 1], feetOffset) - feetOffset;
        cs[2] = finiteOr(ghostPlayers[go + 2], 0);
        cs[3] = gYaw;
        cs[4] = finiteOr(ghostPlayers[go + 10], 0);
        cs[5] = finiteOr(ghostPlayers[go + 11], 0);
        cs[6] = 0;
        cs[7] = gAngles.bodyPitch;
        cs[8] = finiteOr(ghostPlayers[go + 12], g); // branch_id
        cs[9] = Math.max(0.24, Math.min(1, alpha));
        cs[10] = 0;
        cs[11] = gAngles.bodyRoll;
        cs[12] = gAngles.bodySpin;
        cs[13] = gFx;
        cs[14] = gAngles.dropY;
        cs[15] = 0;
        this.device.queue.writeBuffer(this._ghostCharBufs[g], 0, cs.buffer, cs.byteOffset, cs.byteLength);
        activeGhostSkins.push(g);
      }
    }

    let rebuildBg = false;
    if (bCount > 0 && bodies) {
      const need = bCount * BODY_STRIDE;
      if (ensureStorageSlot(this.device, this.bodySlot, need)) rebuildBg = true;
      writeFloatSlice(this.device, this.bodySlot, bodies, need);
    }
    if (player && player.length >= PLAYER_STRIDE) {
      writeFloatSlice(this.device, this.playerSlot, player, PLAYER_STRIDE);
    }
    if (gpCount > 0 && ghostPlayers) {
      const need = gpCount * GHOST_PLAYER_STRIDE;
      if (ensureStorageSlot(this.device, this.ghostPlayerSlot, need)) rebuildBg = true;
      writeFloatSlice(this.device, this.ghostPlayerSlot, ghostPlayers, need);
    }
    if (gbCount > 0 && ghostBodies) {
      const need = gbCount * GHOST_BODY_STRIDE;
      if (ensureStorageSlot(this.device, this.ghostBodySlot, need)) rebuildBg = true;
      writeFloatSlice(this.device, this.ghostBodySlot, ghostBodies, need);
    }
    if (trCount > 0 && trails) {
      const need = trCount * TRAIL_STRIDE;
      if (ensureStorageSlot(this.device, this.trailSlot, need)) rebuildBg = true;
      writeFloatSlice(this.device, this.trailSlot, trails, need);
    }
    if (rebuildBg) this._rebuildStorageBindGroups();

    const swapView = this.context.getCurrentTexture().createView();
    const colorAttachment = this.msaaTex
      ? {
          view: this.msaaTex.createView(),
          resolveTarget: swapView,
          clearValue: { r: 0.012, g: 0.028, b: 0.020, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'discard',
        }
      : {
          view: swapView,
          clearValue: { r: 0.012, g: 0.028, b: 0.020, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        };

    const encoder = this.device.createCommandEncoder({ label: 'mtx-frame' });
    const rp = encoder.beginRenderPass({
      label: 'mtx-main-pass',
      colorAttachments: [colorAttachment],
      depthStencilAttachment: {
        view: this.depthTex.createView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    });

    // 1. Matrix Construct sky & digital rain
    rp.setPipeline(this.skyPipe);
    rp.setBindGroup(0, this.bgUniform);
    rp.draw(3, 1, 0, 0);

    // 2. Polished marble floor, contact shadows & time ripples
    rp.setPipeline(this.floorPipe);
    rp.setBindGroup(0, this.bgFloor);
    rp.setVertexBuffer(0, this.floorVB);
    rp.draw(this.floorVertCount, 1, 0, 0);

    // 3. Instanced solid world props / architecture / bullets
    if (bCount > 0 && bodies) {
      rp.setPipeline(this.bodyPipe);
      rp.setBindGroup(0, this.bgBodies);

      rp.setBindGroup(1, this.shapeBgs[0]);
      rp.setVertexBuffer(0, this.boxVB);
      rp.draw(this.boxVertCount, bCount, 0, 0);

      rp.setBindGroup(1, this.shapeBgs[1]);
      rp.setVertexBuffer(0, this.sphereVB);
      rp.draw(this.sphereVertCount, bCount, 0, 0);

      rp.setBindGroup(1, this.shapeBgs[2]);
      rp.setVertexBuffer(0, this.capsuleVB);
      rp.draw(this.capsuleVertCount, bCount, 0, 0);

      rp.setBindGroup(1, this.shapeBgs[3]);
      rp.setVertexBuffer(0, this.ladderVB);
      rp.draw(this.ladderVertCount, bCount, 0, 0);

      rp.setBindGroup(1, this.shapeBgs[4]);
      rp.setVertexBuffer(0, this.katanaVB);
      rp.draw(this.katanaVertCount, bCount, 0, 0);
    }

    // 4. Neo & Red-Eye Enemy Agents (clean GPU-skinned GLB rig, or sleek procedural fallback)
    if (useSkinnedNeo || activeAgentSkins.length > 0) {
      rp.setPipeline(this._skinNeoPipe);
      if (useSkinnedNeo) {
        rp.setBindGroup(0, this._bgSkinNeo);
        for (let i = 0; i < this._rigPrimitives.length; i++) {
          const prim = this._rigPrimitives[i];
          rp.setBindGroup(1, this._matTagBgs[prim.matTag]);
          rp.setVertexBuffer(0, prim.vb);
          rp.setIndexBuffer(prim.ib, prim.indexFormat);
          rp.drawIndexed(prim.indexCount, 1, 0, 0, 0);
        }
      }
      for (let k = 0; k < activeAgentSkins.length; k++) {
        const a = activeAgentSkins[k];
        rp.setBindGroup(0, this._bgSkinAgents[a]);
        for (let i = 0; i < this._rigPrimitives.length; i++) {
          const prim = this._rigPrimitives[i];
          rp.setBindGroup(1, this._matTagBgs[prim.matTag]);
          rp.setVertexBuffer(0, prim.vb);
          rp.setIndexBuffer(prim.ib, prim.indexFormat);
          rp.drawIndexed(prim.indexCount, 1, 0, 0, 0);
        }
      }
    }
    if (!useSkinnedNeo && player && player.length >= PLAYER_STRIDE) {
      rp.setPipeline(this.neoPipe);
      rp.setBindGroup(0, this.bgNeo);
      rp.setVertexBuffer(0, this.neoVB);
      rp.draw(this.neoVertCount, 1, 0, 0);
    }

    // 4b. Millimeter-locked Katana attached to Neo's hand_r bone
    if (drawHeldKatana) {
      rp.setPipeline(this._heldKatanaPipe);
      rp.setBindGroup(0, this._bgHeldKatana);
      rp.setVertexBuffer(0, this.katanaVB);
      rp.draw(this.katanaVertCount, 1, 0, 0);
    }

    // 5a. Holographic parallel-timeline Ghost Neo(s)
    if (activeGhostSkins.length > 0) {
      rp.setPipeline(this._ghostSkinNeoPipe);
      for (let k = 0; k < activeGhostSkins.length; k++) {
        const g = activeGhostSkins[k];
        rp.setBindGroup(0, this._bgGhostSkinNeos[g]);
        for (let i = 0; i < this._rigPrimitives.length; i++) {
          const prim = this._rigPrimitives[i];
          rp.setBindGroup(1, this._matTagBgs[prim.matTag]);
          rp.setVertexBuffer(0, prim.vb);
          rp.setIndexBuffer(prim.ib, prim.indexFormat);
          rp.drawIndexed(prim.indexCount, 1, 0, 0, 0);
        }
      }
    } else if (gpCount > 0 && ghostPlayers) {
      rp.setPipeline(this.ghostNeoPipe);
      rp.setBindGroup(0, this.bgGhostNeo);
      rp.setVertexBuffer(0, this.neoVB);
      rp.draw(this.neoVertCount, gpCount, 0, 0);
    }

    // 5b. Holographic divergent Ghost Props
    if (gbCount > 0 && ghostBodies) {
      rp.setPipeline(this.ghostBodyPipe);
      rp.setBindGroup(0, this.bgGhostBodies);

      rp.setBindGroup(1, this.shapeBgs[0]);
      rp.setVertexBuffer(0, this.boxVB);
      rp.draw(this.boxVertCount, gbCount, 0, 0);

      rp.setBindGroup(1, this.shapeBgs[1]);
      rp.setVertexBuffer(0, this.sphereVB);
      rp.draw(this.sphereVertCount, gbCount, 0, 0);

      rp.setBindGroup(1, this.shapeBgs[2]);
      rp.setVertexBuffer(0, this.capsuleVB);
      rp.draw(this.capsuleVertCount, gbCount, 0, 0);

      rp.setBindGroup(1, this.shapeBgs[4]);
      rp.setVertexBuffer(0, this.katanaVB);
      rp.draw(this.katanaVertCount, gbCount, 0, 0);
    }

    // 6. Additive concentric bullet-time wake ripple ribbons
    if (trCount > 0 && trails) {
      rp.setPipeline(this.trailPipe);
      rp.setBindGroup(0, this.bgTrails);
      rp.draw(6, trCount, 0, 0);
    }

    rp.end();
    this.device.queue.submit([encoder.finish()]);
  }

  dispose() {
    this._disposed = true;
    const destroySafe = (obj) => {
      try { obj?.destroy?.(); } catch {}
    };
    destroySafe(this.msaaTex);
    destroySafe(this.depthTex);
    destroySafe(this.uniformBuf);
    destroySafe(this._heldKatanaBuf);
    destroySafe(this.bodySlot?.buffer);
    destroySafe(this.playerSlot?.buffer);
    destroySafe(this.ghostPlayerSlot?.buffer);
    destroySafe(this.ghostBodySlot?.buffer);
    destroySafe(this.trailSlot?.buffer);
    for (const buf of this.shapeBufs) destroySafe(buf);
    destroySafe(this.floorVB);
    destroySafe(this.boxVB);
    destroySafe(this.sphereVB);
    destroySafe(this.capsuleVB);
    destroySafe(this.ladderVB);
    destroySafe(this.katanaVB);
    destroySafe(this.neoVB);
    for (const p of this._rigPrimitives) {
      destroySafe(p.vb);
      destroySafe(p.ib);
    }
    this._rigPrimitives = [];
    for (const b of this._matTagBufs) destroySafe(b);
    this._matTagBufs = [];
    destroySafe(this._neoJointBuf);
    destroySafe(this._neoCharBuf);
    for (const b of this._ghostJointBufs) destroySafe(b);
    for (const b of this._ghostCharBufs) destroySafe(b);
    this._ghostJointBufs = [];
    this._ghostCharBufs = [];
    for (const b of this._agentJointBufs) destroySafe(b);
    for (const b of this._agentCharBufs) destroySafe(b);
    this._agentJointBufs = [];
    this._agentCharBufs = [];
    this._bgSkinAgents = [];
    this._heldKatanaBuf = null;
    this._bgHeldKatana = null;
    this._heldKatanaPipe = null;
    this._rigReady = false;
    this.msaaTex = null;
    this.depthTex = null;
    this.device = null;
    this.context = null;
  }
}
