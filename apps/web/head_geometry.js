// Head 3D — Unified Conformal Anatomy Geometry Builder
// Loads registered LeePerrySmith scan + CC0 ScatteringSkull (articulated cranium & mandible),
// builds a high-resolution Skin Envelope Sampler so every bone & muscle sits strictly inside
// the skin surface, and sculpts broad surface-conforming anatomical muscle sheets, fans,
// continuous perioral/periorbital sphincters, and the ivory Galea Aponeurotica cap.

import { BONE_STRIDE, MUSCLE_STRIDE, JOINT_STRIDE } from './head_constants.js';

// Shared registration matching scripts/build_head_skull.mjs
// Tuned so LeePerrySmith's real sculpted open eyelid loops center at (±0.0287, +0.0045, +0.070)
// and open mouth loop centers at (0.0, -0.0597, +0.082), matching skull orbits & dental arch!
export const HEAD_SCAN_ALIGN = {
  scale: 0.0465,
  yaw: 0.042,
  offsetX: 0.0009,
  offsetY: -0.0760,
  offsetZ: -0.008,
};

// Mandible rest pivot in head-space meters (matches BONE_MANDIBLE in anatomy.blood)
const MANDIBLE_PIVOT_Y = -0.016;

// Eye rest centers in head-space meters (aligned with skull orbits & sculpted eyelids)
export const EYE_CENTER_X = 0.0288;
export const EYE_CENTER_Y = 0.0040;
export const EYE_CENTER_Z = 0.0642;

// Solid geometry vertex format: 10 floats
// px, py, pz, nx, ny, nz, u, v, matId, boneIdx
// matId: 0=bone, 1=cartilage(subtle), 2=enamel, 3=eye, 4=ear, 5=cavity_dark,
//        6=joint_pivot, 7=tmj_rail, 8=force_vec, 9=modiolus, 10=ligament, 11=landmark
export const SOLID_STRIDE = 10;

// Dynamic muscle vertex format: 10 floats
// px, py, pz, nx, ny, nz, u(along fiber 0..1), v(across 0..1), act, flags
// flags: bit0=isDeep(1), +4=isSelected, +8=isGalea(aponeurosis), +16=isTendonBand
export const MUSCLE_VERT_STRIDE = 10;

function v3Norm(x, y, z) {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

function v3Cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0 || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

function parseGlb(buf) {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546C67) throw new Error('Invalid GLB header');
  let off = 12;
  let gltf = null;
  let bin = null;
  while (off + 8 <= buf.byteLength) {
    const chunkLen = dv.getUint32(off, true);
    const chunkType = dv.getUint32(off + 4, true);
    off += 8;
    if (chunkType === 0x4E4F534A) {
      gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, off, chunkLen)));
    } else if (chunkType === 0x004E4942) {
      bin = new Uint8Array(buf, off, chunkLen);
    }
    off += chunkLen;
  }
  if (!gltf || !bin) throw new Error('Incomplete GLB chunks');
  return { gltf, bin };
}

function readAccessorVec3(gltf, binDv, accIdx) {
  const acc = gltf.accessors[accIdx];
  const bv = gltf.bufferViews[acc.bufferView];
  const off = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const stride = bv.byteStride || 12;
  const out = new Float32Array(acc.count * 3);
  for (let i = 0; i < acc.count; i++) {
    const r = off + i * stride;
    out[i * 3] = binDv.getFloat32(r, true);
    out[i * 3 + 1] = binDv.getFloat32(r + 4, true);
    out[i * 3 + 2] = binDv.getFloat32(r + 8, true);
  }
  return out;
}

function readAccessorIndices(gltf, binDv, accIdx) {
  const acc = gltf.accessors[accIdx];
  const bv = gltf.bufferViews[acc.bufferView];
  const off = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const out = new Uint32Array(acc.count);
  for (let i = 0; i < acc.count; i++) {
    if (acc.componentType === 5125) out[i] = binDv.getUint32(off + i * 4, true);
    else if (acc.componentType === 5123) out[i] = binDv.getUint16(off + i * 2, true);
    else out[i] = binDv.getUint8(off + i);
  }
  return out;
}

export async function loadHeadScanGlb(url = '/head_scan.glb') {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const { gltf, bin } = parseGlb(await res.arrayBuffer());
  const binDv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const prim = gltf.meshes[0].primitives[0];
  const raw = readAccessorVec3(gltf, binDv, prim.attributes.POSITION);
  const rawIdx = readAccessorIndices(gltf, binDv, prim.indices);
  const rawVertCount = raw.length / 3;
  const allPos = new Float32Array(raw.length);

  const { scale, yaw, offsetX, offsetY, offsetZ } = HEAD_SCAN_ALIGN;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  for (let i = 0; i < rawVertCount; i++) {
    const rx = raw[i * 3];
    const ry = raw[i * 3 + 1];
    const rz = raw[i * 3 + 2];
    allPos[i * 3] = (rx * cy + rz * sy) * scale + offsetX;
    allPos[i * 3 + 1] = ry * scale + offsetY;
    allPos[i * 3 + 2] = (-rx * sy + rz * cy) * scale + offsetZ;
  }

  // Extract ONLY the main outer face/head/ears/neck UV island + lower shoulder caps.
  // Drops all 10 internal eye-socket liner islands & internal mouth-pouch islands
  // (which previously covered the sculpted open eyelids & poked grey strips out the chin!).
  const parent = new Int32Array(rawVertCount);
  for (let i = 0; i < rawVertCount; i++) parent[i] = i;
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  for (let t = 0; t < rawIdx.length; t += 3) {
    union(rawIdx[t], rawIdx[t + 1]);
    union(rawIdx[t + 1], rawIdx[t + 2]);
  }
  const compStats = new Map();
  for (let t = 0; t < rawIdx.length; t += 3) {
    const c = find(rawIdx[t]);
    let s = compStats.get(c);
    if (!s) {
      s = { tris: 0, maxY: -999 };
      compStats.set(c, s);
    }
    s.tris++;
    for (let k = 0; k < 3; k++) {
      const py = allPos[rawIdx[t + k] * 3 + 1];
      if (py > s.maxY) s.maxY = py;
    }
  }
  let mainId = -1;
  let mainTris = 0;
  for (const [id, s] of compStats) {
    if (s.tris > mainTris) {
      mainTris = s.tris;
      mainId = id;
    }
  }
  const keepComps = new Set([mainId]);
  for (const [id, s] of compStats) {
    // Retain lower shoulder/chest bust caps (below neck)
    if (s.tris >= 100 && s.maxY < -0.18) keepComps.add(id);
  }

  // Remap kept vertices densely
  const remap = new Int32Array(rawVertCount).fill(-1);
  const outPosArr = [];
  const outIdxArr = [];
  for (let t = 0; t < rawIdx.length; t += 3) {
    if (!keepComps.has(find(rawIdx[t]))) continue;
    for (let k = 0; k < 3; k++) {
      const vi = rawIdx[t + k];
      let ni = remap[vi];
      if (ni < 0) {
        ni = outPosArr.length / 3;
        remap[vi] = ni;
        outPosArr.push(allPos[vi * 3], allPos[vi * 3 + 1], allPos[vi * 3 + 2]);
      }
      outIdxArr.push(ni);
    }
  }

  // ── 1) Open smooth almond-shaped palpebral fissures in LeePerrySmith's closed eyelids ──
  // Drops ONLY the closed-lid cap triangles (z > 0.0725) inside a natural relaxed almond
  // aperture, then projects the newly created eye-rim vertices cleanly onto the exact
  // smooth almond curve flush over the eyeball sphere (ZERO jagged stair-step, ZERO bulging).
  const EYE_RX = 0.0110;
  const EYE_UP = 0.0038;
  const EYE_LO = 0.0030;
  const EYE_R = 0.0112;
  const eyeArc = (u) => {
    const uc = clamp(u, -1, 1);
    const arch = Math.sqrt(Math.max(0, 1 - uc * uc));
    const tilt = uc * 0.0009;
    return [
      EYE_CENTER_Y + tilt + EYE_UP * arch,
      EYE_CENTER_Y + tilt - EYE_LO * Math.pow(arch, 0.85),
      EYE_CENTER_Y + tilt,
    ];
  };

  // Mark original boundary edges before cutting so we only smooth newly-cut eye rim verts
  const origEdgeCnt = new Map();
  const ek = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  for (let t = 0; t < outIdxArr.length; t += 3) {
    const a = outIdxArr[t], b = outIdxArr[t + 1], c = outIdxArr[t + 2];
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const key = ek(u, v);
      origEdgeCnt.set(key, (origEdgeCnt.get(key) || 0) + 1);
    }
  }
  const origBound = new Set();
  for (const [key, cnt] of origEdgeCnt) {
    if (cnt === 1) {
      const sp = key.indexOf('_');
      origBound.add(Number(key.slice(0, sp)));
      origBound.add(Number(key.slice(sp + 1)));
    }
  }

  const openIdx = [];
  for (let t = 0; t < outIdxArr.length; t += 3) {
    const a = outIdxArr[t], b = outIdxArr[t + 1], c = outIdxArr[t + 2];
    const mx = (outPosArr[a * 3] + outPosArr[b * 3] + outPosArr[c * 3]) / 3;
    const my = (outPosArr[a * 3 + 1] + outPosArr[b * 3 + 1] + outPosArr[c * 3 + 1]) / 3;
    const mz = (outPosArr[a * 3 + 2] + outPosArr[b * 3 + 2] + outPosArr[c * 3 + 2]) / 3;
    let drop = false;
    if (mz > 0.0725) {
      const ax = Math.abs(mx);
      const u = (ax - EYE_CENTER_X) / EYE_RX;
      if (Math.abs(u) < 1.0) {
        const [yUp, yLo] = eyeArc(u);
        if (my < yUp && my > yLo) drop = true;
      }
    }
    if (!drop) openIdx.push(a, b, c);
  }

  // Smoothly project newly-created eye aperture boundary vertices onto the exact almond lid rim
  const cutEdgeCnt = new Map();
  for (let t = 0; t < openIdx.length; t += 3) {
    const a = openIdx[t], b = openIdx[t + 1], c = openIdx[t + 2];
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const key = ek(u, v);
      cutEdgeCnt.set(key, (cutEdgeCnt.get(key) || 0) + 1);
    }
  }
  const newEyeRim = new Set();
  for (const [key, cnt] of cutEdgeCnt) {
    if (cnt === 1) {
      const sp = key.indexOf('_');
      for (const vi of [Number(key.slice(0, sp)), Number(key.slice(sp + 1))]) {
        if (origBound.has(vi)) continue;
        const vx = outPosArr[vi * 3], vy = outPosArr[vi * 3 + 1], vz = outPosArr[vi * 3 + 2];
        if (vz > 0.072 && Math.abs(Math.abs(vx) - EYE_CENTER_X) < 0.0135 && Math.abs(vy - EYE_CENTER_Y) < 0.008) {
          newEyeRim.add(vi);
        }
      }
    }
  }
  for (const vi of newEyeRim) {
    const vx = outPosArr[vi * 3];
    const vy = outPosArr[vi * 3 + 1];
    const s = vx >= 0 ? 1 : -1;
    const ax = Math.abs(vx);
    const u = clamp((ax - EYE_CENTER_X) / EYE_RX, -0.98, 0.98);
    const [yUp, yLo, yMid] = eyeArc(u);
    const targetY = vy >= yMid ? yUp : yLo;
    const targetX = s * (EYE_CENTER_X + u * EYE_RX);
    const dx = targetX - s * EYE_CENTER_X;
    const dy = targetY - EYE_CENTER_Y;
    const sphereFront = EYE_CENTER_Z + Math.sqrt(Math.max(0.00001, EYE_R * EYE_R - dx * dx - dy * dy));
    // Tuck rim cleanly onto the curved eyeball surface with 1.0 mm eyelid thickness
    outPosArr[vi * 3] = targetX;
    outPosArr[vi * 3 + 1] = targetY;
    outPosArr[vi * 3 + 2] = Math.min(outPosArr[vi * 3 + 2], sphereFront + 0.0014);
  }

  // ── 2) Cleanly unzip the welded anterior mouth seam so lips part smoothly ──
  // Guarantees the strict invariant for every interior anterior mouth triangle (|mx| < 0.0225):
  //   - every vertex of an UPPER triangle sits strictly ABOVE seamY(x) (rides Cranium)
  //   - every vertex of a LOWER triangle sits strictly BELOW seamY(x) (rides Mandible)
  // Zero triangles can straddle the fissure -> ZERO stretched vertical ribbons!
  const seamYAt = (x) => -0.0554 - 0.0014 * Math.min(1, Math.pow(Math.abs(x) / 0.024, 2));
  const origVertCount = outPosArr.length / 3;
  const dupForLower = new Int32Array(origVertCount).fill(-1);
  const usedByUpper = new Uint8Array(origVertCount);
  const triClass = new Uint8Array(openIdx.length / 3); // 0=neutral, 1=upper, 2=lower

  for (let t = 0; t < openIdx.length; t += 3) {
    const a = openIdx[t], b = openIdx[t + 1], c = openIdx[t + 2];
    const mx = (outPosArr[a * 3] + outPosArr[b * 3] + outPosArr[c * 3]) / 3;
    const my = (outPosArr[a * 3 + 1] + outPosArr[b * 3 + 1] + outPosArr[c * 3 + 1]) / 3;
    const mz = (outPosArr[a * 3 + 2] + outPosArr[b * 3 + 2] + outPosArr[c * 3 + 2]) / 3;
    if (Math.abs(mx) < 0.0225 && mz > 0.079 && my > -0.069 && my < -0.045) {
      const sy = seamYAt(mx);
      if (my >= sy) {
        triClass[t / 3] = 1;
        usedByUpper[a] = 1; usedByUpper[b] = 1; usedByUpper[c] = 1;
      } else {
        triClass[t / 3] = 2;
      }
    }
  }

  // First duplicate shared seam verts used by LOWER triangles and clamp them strictly < seamY
  for (let t = 0; t < openIdx.length; t += 3) {
    if (triClass[t / 3] !== 2) continue;
    for (let k = 0; k < 3; k++) {
      const vi = openIdx[t + k];
      const vx = outPosArr[vi * 3];
      const sy = seamYAt(vx);
      const eps = 0.00025 * Math.max(0.25, smoothstep(0.0230, 0.014, Math.abs(vx)));
      if (usedByUpper[vi]) {
        let di = dupForLower[vi];
        if (di < 0) {
          di = outPosArr.length / 3;
          dupForLower[vi] = di;
          outPosArr.push(vx, Math.min(outPosArr[vi * 3 + 1], sy - eps), outPosArr[vi * 3 + 2]);
        }
        openIdx[t + k] = di;
      } else if (outPosArr[vi * 3 + 1] >= sy - eps) {
        outPosArr[vi * 3 + 1] = sy - eps;
      }
    }
  }
  // Then clamp every UPPER seam vert strictly > seamY so ZERO upper verts grab mandible weight
  for (let vi = 0; vi < origVertCount; vi++) {
    if (!usedByUpper[vi]) continue;
    const vx = outPosArr[vi * 3];
    const sy = seamYAt(vx);
    const eps = 0.00025 * Math.max(0.25, smoothstep(0.0230, 0.014, Math.abs(vx)));
    if (outPosArr[vi * 3 + 1] <= sy + eps) {
      outPosArr[vi * 3 + 1] = sy + eps;
    }
  }

  const positions = new Float32Array(outPosArr);
  const indices = new Uint32Array(openIdx);
  return { positions, indices, vertCount: positions.length / 3, triCount: Math.floor(indices.length / 3) };
}

export async function loadHeadSkullGlb(url = '/head_skull.glb') {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const { gltf, bin } = parseGlb(await res.arrayBuffer());
  const binDv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const result = {};
  for (const mesh of gltf.meshes) {
    const prim = mesh.primitives[0];
    result[mesh.name] = {
      positions: readAccessorVec3(gltf, binDv, prim.attributes.POSITION),
      normals: prim.attributes.NORMAL !== undefined ? readAccessorVec3(gltf, binDv, prim.attributes.NORMAL) : null,
      indices: readAccessorIndices(gltf, binDv, prim.indices),
    };
  }
  return result;
}

// ── Head Surface Envelope Sampler ───────────────────────────────────────────
// Precomputes a smooth cylindrical outer-surface radius grid AND a high-res
// anterior frontal depth map directly from the registered head_scan.glb mesh.
// Guarantees every muscle sheet hugs the face flush and NEVER pokes outside skin.
export function buildSkinEnvelope(positions, _indices) {
  const NTH = 128;
  const NY = 96;
  const Y_MIN = -0.21;
  const Y_MAX = 0.11;
  const rGrid = new Float32Array(NTH * NY);
  const nVerts = positions ? Math.floor(positions.length / 3) : 0;

  if (nVerts > 0) {
    for (let i = 0; i < nVerts; i++) {
      const x = positions[i * 3];
      const y = positions[i * 3 + 1];
      const z = positions[i * 3 + 2];
      if (y < Y_MIN || y > Y_MAX) continue;
      // Exclude wide ear pinnae outer tips from distorting temporal/cheek envelope
      const ax = Math.abs(x);
      if (ax > 0.072 && y > -0.045 && y < 0.032 && z < 0.015 && z > -0.048) continue;
      const r = Math.hypot(x, z);
      const th = Math.atan2(x, z);
      const u = clamp(Math.floor((th / (Math.PI * 2) + 0.5) * NTH), 0, NTH - 1);
      const v = clamp(Math.floor(((y - Y_MIN) / (Y_MAX - Y_MIN)) * (NY - 1)), 0, NY - 1);
      const k = v * NTH + u;
      if (r > rGrid[k]) rGrid[k] = r;
    }

    // Fill missing cells from neighbors & apply gentle 2-pass smoothing
    for (let pass = 0; pass < 4; pass++) {
      const src = new Float32Array(rGrid);
      for (let v = 0; v < NY; v++) {
        for (let u = 0; u < NTH; u++) {
          const k = v * NTH + u;
          if (src[k] < 0.008) {
            const up = Math.max(0, v - 1), dn = Math.min(NY - 1, v + 1);
            const l = (u + NTH - 1) % NTH, r = (u + 1) % NTH;
            rGrid[k] = Math.max(src[up * NTH + u], src[dn * NTH + u], src[v * NTH + l], src[v * NTH + r]);
          }
        }
      }
    }
    for (let pass = 0; pass < 2; pass++) {
      const src = new Float32Array(rGrid);
      for (let v = 1; v < NY - 1; v++) {
        for (let u = 0; u < NTH; u++) {
          const l = (u + NTH - 1) % NTH, r = (u + 1) % NTH;
          const k = v * NTH + u;
          const avg = (src[k] * 2 + src[k - NTH] + src[k + NTH] + src[v * NTH + l] + src[v * NTH + r]) / 6;
          rGrid[k] = avg;
        }
      }
    }
  } else {
    // Analytic fallback matching procedural bust
    for (let v = 0; v < NY; v++) {
      const y = Y_MIN + (v / (NY - 1)) * (Y_MAX - Y_MIN);
      for (let u = 0; u < NTH; u++) {
        const th = ((u / NTH) - 0.5) * Math.PI * 2;
        const yr = (y - 0.015) / 0.095;
        const vr = Math.sqrt(Math.max(0.02, 1 - clamp(yr * yr, 0, 0.98)));
        const headR = (0.072 + 0.018 * Math.max(0, Math.cos(th))) * vr;
        const neckR = 0.056 + Math.max(0, (-0.11 - y) * 0.45);
        rGrid[v * NTH + u] = y > -0.10 ? Math.max(headR, 0.02) : neckR;
      }
    }
  }

  // Bilinear sample cylindrical skin radius at (theta, y)
  function sampleR(x, y, z) {
    const th = Math.atan2(x, z);
    const uf = (th / (Math.PI * 2) + 0.5) * NTH - 0.5;
    const vf = clamp(((y - Y_MIN) / (Y_MAX - Y_MIN)) * (NY - 1), 0, NY - 1);
    const u0 = ((Math.floor(uf) % NTH) + NTH) % NTH;
    const u1 = (u0 + 1) % NTH;
    const tu = uf - Math.floor(uf);
    const v0 = Math.min(NY - 2, Math.floor(vf));
    const v1 = v0 + 1;
    const tv = vf - v0;
    const r00 = rGrid[v0 * NTH + u0];
    const r10 = rGrid[v0 * NTH + u1];
    const r01 = rGrid[v1 * NTH + u0];
    const r11 = rGrid[v1 * NTH + u1];
    const a = r00 * (1 - tu) + r10 * tu;
    const b = r01 * (1 - tu) + r11 * tu;
    return a * (1 - tv) + b * tv;
  }

    // Project point strictly onto (skinRadius - depth) along head radial axis
  // Note: uses minimum clearance across a tiny neighbor band so muscles NEVER poke out
  // near steep concave valleys (eyes, nose crease, jawline, clavicle slope).
  function sampleMinR(x, y, z) {
    const r0 = sampleR(x, y, z);
    const r1 = sampleR(x, Math.min(Y_MAX, y + 0.006), z);
    const r2 = sampleR(x, Math.max(Y_MIN, y - 0.006), z);
    const r3 = sampleR(x + 0.005, y, z);
    const r4 = sampleR(x - 0.005, y, z);
    return Math.min(r0, r1, r2, r3, r4);
  }

  function projectAtDepth(x, y, z, depth) {
    const rad = Math.hypot(x, z);
    if (rad < 1e-5) return [x, y, z];
    const neckExtra = y < -0.105 ? Math.min(0.012, (-0.105 - y) * 0.10) : 0.0;
    const baseR = sampleMinR(x, y, z);
    const sr = Math.max(0.014, baseR - (depth + neckExtra));
    const s = sr / rad;
    return [x * s, y, z * s];
  }

  // Clamp point strictly inside (skinRadius - minDepth) so nothing ever pokes through skin
  function clampInside(x, y, z, minDepth) {
    const rad = Math.hypot(x, z);
    if (rad < 1e-5) return [x, y, z];
    const maxR = Math.max(0.012, sampleR(x, y, z) - minDepth);
    if (rad > maxR) {
      const s = maxR / rad;
      return [x * s, y, z * s];
    }
    return [x, y, z];
  }

  return { sampleR, projectAtDepth, clampInside };
}

class MeshBuilder {
  constructor() {
    this.v = [];
    this.i = [];
  }

  vert(px, py, pz, nx, ny, nz, u, v, matId, extra = 0) {
    const n = v3Norm(nx, ny, nz);
    const id = this.v.length / SOLID_STRIDE;
    this.v.push(px, py, pz, n[0], n[1], n[2], u, v, matId, extra);
    return id;
  }

  tri(a, b, c) {
    this.i.push(a, b, c);
  }

  addRawMesh(positions, normals, indices, matId, boneIdx, offsetY = 0) {
    const base = this.v.length / SOLID_STRIDE;
    const nV = positions.length / 3;
    for (let i = 0; i < nV; i++) {
      const k = i * 3;
      const nx = normals ? normals[k] : 0;
      const ny = normals ? normals[k + 1] : 0;
      const nz = normals ? normals[k + 2] : 1;
      this.vert(positions[k], positions[k + 1] + offsetY, positions[k + 2], nx, ny, nz, 0.5, 0.5, matId, boneIdx);
    }
    for (let t = 0; t < indices.length; t += 3) {
      this.tri(base + indices[t], base + indices[t + 1], base + indices[t + 2]);
    }
  }

  addEllipsoid(cx, cy, cz, rx, ry, rz, segU, segV, matId, boneIdx) {
    const base = this.v.length / SOLID_STRIDE;
    for (let iv = 0; iv <= segV; iv++) {
      const vf = iv / segV;
      const phi = vf * Math.PI;
      const sp = Math.sin(phi);
      const cp = Math.cos(phi);
      for (let iu = 0; iu <= segU; iu++) {
        const uf = iu / segU;
        const theta = (uf - 0.5) * Math.PI * 2;
        const st = Math.sin(theta);
        const ct = Math.cos(theta);
        this.vert(
          cx + st * sp * rx,
          cy + cp * ry,
          cz + ct * sp * rz,
          st * sp / (rx || 1),
          cp / (ry || 1),
          ct * sp / (rz || 1),
          uf, vf, matId, boneIdx,
        );
      }
    }
    const row = segU + 1;
    for (let iv = 0; iv < segV; iv++) {
      for (let iu = 0; iu < segU; iu++) {
        const a = base + iv * row + iu;
        const b = a + 1;
        const c = base + (iv + 1) * row + iu;
        const d = c + 1;
        this.tri(a, c, b);
        this.tri(b, c, d);
      }
    }
  }

  addTube(pts, radiiX, radiiY, segs, matId, boneIdx, capEnds = true) {
    const n = pts.length;
    const base = this.v.length / SOLID_STRIDE;
    for (let k = 0; k < n; k++) {
      const p = pts[k];
      const pPrev = pts[Math.max(0, k - 1)];
      const pNext = pts[Math.min(n - 1, k + 1)];
      const tang = v3Norm(pNext[0] - pPrev[0], pNext[1] - pPrev[1], pNext[2] - pPrev[2]);
      let up = Math.abs(tang[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
      let side = v3Cross(tang, up);
      side = v3Norm(side[0], side[1], side[2]);
      up = v3Cross(side, tang);
      const rx = radiiX[k];
      const ry = radiiY[k];
      const uf = k / Math.max(1, n - 1);
      for (let s = 0; s <= segs; s++) {
        const ang = (s / segs) * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        this.vert(
          p[0] + side[0] * ca * rx + up[0] * sa * ry,
          p[1] + side[1] * ca * rx + up[1] * sa * ry,
          p[2] + side[2] * ca * rx + up[2] * sa * ry,
          side[0] * ca + up[0] * sa,
          side[1] * ca + up[1] * sa,
          side[2] * ca + up[2] * sa,
          uf, s / segs, matId, boneIdx,
        );
      }
    }
    const row = segs + 1;
    for (let k = 0; k < n - 1; k++) {
      for (let s = 0; s < segs; s++) {
        const a = base + k * row + s;
        const b = a + 1;
        const c = base + (k + 1) * row + s;
        const d = c + 1;
        this.tri(a, b, c);
        this.tri(b, d, c);
      }
    }
    if (capEnds) {
      const c0 = this.vert(pts[0][0], pts[0][1], pts[0][2], -1, 0, 0, 0, 0.5, matId, boneIdx);
      for (let s = 0; s < segs; s++) this.tri(c0, base + s + 1, base + s);
      const last = base + (n - 1) * row;
      const c1 = this.vert(pts[n - 1][0], pts[n - 1][1], pts[n - 1][2], 1, 0, 0, 1, 0.5, matId, boneIdx);
      for (let s = 0; s < segs; s++) this.tri(c1, last + s, last + s + 1);
    }
  }

  addBox(cx, cy, cz, hx, hy, hz, matId, boneIdx) {
    const faces = [
      [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      [[-1, 0, 0], [0, 1, 0], [0, 0, -1]],
      [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
      [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
      [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
      [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
    ];
    for (const [n, u, v] of faces) {
      const base = this.v.length / SOLID_STRIDE;
      const ext = (ax) => ax[0] * hx + ax[1] * hy + ax[2] * hz;
      const en = Math.abs(ext(n)), eu = Math.abs(ext(u)), ev = Math.abs(ext(v));
      for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        this.vert(
          cx + n[0] * en + u[0] * su * eu + v[0] * sv * ev,
          cy + n[1] * en + u[1] * su * eu + v[1] * sv * ev,
          cz + n[2] * en + u[2] * su * eu + v[2] * sv * ev,
          n[0], n[1], n[2], su * 0.5 + 0.5, sv * 0.5 + 0.5, matId, boneIdx,
        );
      }
      this.tri(base, base + 1, base + 2);
      this.tri(base, base + 2, base + 3);
    }
  }

  build() {
    return {
      verts: new Float32Array(this.v),
      indices: new Uint32Array(this.i),
    };
  }
}

export function buildStaticAnatomy(skullGlb = null) {
  // Bone indices: 0=C3-C7, 1=C2, 2=C1, 3=Cranium, 4=Mandible, 5=Hyoid, 6=EyeL, 7=EyeR
  const skel = new MeshBuilder();
  const hasRealSkull = Boolean(skullGlb && skullGlb.cranium && skullGlb.mandible);

  if (hasRealSkull) {
    // Museum-grade CC0 ScatteringSkull cranium (bone 3) & articulated mandible (bone 4 local!)
    skel.addRawMesh(skullGlb.cranium.positions, skullGlb.cranium.normals, skullGlb.cranium.indices, 0, 3, 0);
    skel.addRawMesh(skullGlb.mandible.positions, skullGlb.mandible.normals, skullGlb.mandible.indices, 0, 4, -MANDIBLE_PIVOT_Y);
    // Dark recessed interior backplates behind piriform nasal aperture & oral cavity for dramatic depth
    skel.addEllipsoid(0, -0.025, 0.056, 0.014, 0.018, 0.018, 12, 10, 5, 3);
    skel.addEllipsoid(0, -0.058, 0.044, 0.026, 0.019, 0.019, 12, 10, 5, 3);
    for (const s of [1, -1]) {
      skel.addEllipsoid(s * EYE_CENTER_X, EYE_CENTER_Y, EYE_CENTER_Z - 0.011, 0.015, 0.014, 0.014, 12, 10, 5, 3);
    }
  } else {
    // Clean procedural fallback skull (no protruding blue ear/nose blobs)
    skel.addEllipsoid(0, 0.020, -0.008, 0.062, 0.072, 0.080, 24, 18, 0, 3);
    skel.addEllipsoid(0, -0.036, 0.046, 0.034, 0.022, 0.024, 16, 12, 0, 3);
    skel.addEllipsoid(0, -0.026, 0.062, 0.010, 0.014, 0.010, 10, 8, 5, 3);
    for (const s of [1, -1]) {
      skel.addEllipsoid(s * EYE_CENTER_X, EYE_CENTER_Y, EYE_CENTER_Z - 0.012, 0.016, 0.014, 0.014, 12, 10, 5, 3);
      skel.addEllipsoid(s * 0.044, -0.018, 0.048, 0.014, 0.015, 0.014, 10, 8, 0, 3);
    }
    const jawPts = [], jawRx = [], jawRy = [];
    for (let k = 0; k <= 12; k++) {
      const t = (k / 12) * 2 - 1;
      const a = t * 1.45;
      jawPts.push([Math.sin(a) * 0.044, -0.066 - 0.012 * Math.cos(t * 1.2), 0.012 + Math.cos(a) * 0.056]);
      jawRx.push(0.007 + 0.003 * (1 - Math.abs(t)));
      jawRy.push(0.012 + 0.003 * (1 - Math.abs(t)));
    }
    skel.addTube(jawPts, jawRx, jawRy, 10, 0, 4);
  }

  // ── Subtle Hyoid bone (bone 5) ──
  const hyPts = [], hyR = [];
  for (let k = 0; k <= 8; k++) {
    const t = (k / 8) * 2 - 1;
    const ang = t * 1.42;
    hyPts.push([Math.sin(ang) * 0.018, 0.001 * Math.abs(t), Math.cos(ang) * 0.014 - 0.006]);
    hyR.push(0.0032);
  }
  skel.addTube(hyPts, hyR, hyR, 8, 0, 5);

  // ── Refined C1 Atlas (bone 2), C2 Axis (bone 1) & C3-C7 Cervical Spine (bone 0) ──
  const c1Pts = [], c1R = [];
  for (let k = 0; k <= 12; k++) {
    const ang = (k / 12) * Math.PI * 2;
    c1Pts.push([Math.sin(ang) * 0.020, 0, Math.cos(ang) * 0.016]);
    c1R.push(0.0045);
  }
  skel.addTube(c1Pts, c1R, c1R, 8, 0, 2, false);
  skel.addEllipsoid(0, 0, 0, 0.014, 0.008, 0.012, 10, 8, 0, 1);
  skel.addTube([[0, 0.004, 0.007], [0, 0.020, 0.007]], [0.0042, 0.0036], [0.0042, 0.0036], 8, 0, 1);
  for (let v = 0; v < 5; v++) {
    const y = (4 - v) * 0.018;
    const z = 0.006 - Math.abs(v - 2) * 0.002;
    skel.addEllipsoid(0, y, z, 0.018, 0.0062, 0.013, 10, 6, 0, 0);
    skel.addBox(0, y - 0.002, z - 0.020, 0.004, 0.0035, 0.011, 0, 0);
    if (v < 4) skel.addEllipsoid(0, y - 0.009, z, 0.016, 0.0028, 0.012, 8, 4, 1, 0);
  }
  // Subtle recessed tracheal cartilage rings & thyroid cartilage strictly inside neck
  skel.addEllipsoid(0, 0.034, 0.028, 0.010, 0.010, 0.007, 10, 8, 1, 0);
  for (let r = 0; r < 5; r++) {
    skel.addEllipsoid(0, 0.015 - r * 0.0085, 0.026, 0.0075, 0.0026, 0.0065, 10, 5, 1, 0);
  }

  // ── Eyes & Crisp Enamel Teeth (visible in BOTH Écorché AND Surface open-mouth mode!) ──
  const eyesTeeth = new MeshBuilder();
  if (hasRealSkull && skullGlb.teeth_upper && skullGlb.teeth_lower) {
    eyesTeeth.addRawMesh(skullGlb.teeth_upper.positions, skullGlb.teeth_upper.normals, skullGlb.teeth_upper.indices, 2, 3, 0);
    eyesTeeth.addRawMesh(skullGlb.teeth_lower.positions, skullGlb.teeth_lower.normals, skullGlb.teeth_lower.indices, 2, 4, -MANDIBLE_PIVOT_Y);
    // Dark oral cavity interior backdrop behind the dental arches (moves with cranium + mandible)
    eyesTeeth.addEllipsoid(0, -0.058, 0.042, 0.025, 0.018, 0.020, 12, 10, 5, 3);
    eyesTeeth.addEllipsoid(0, -0.068 - MANDIBLE_PIVOT_Y, 0.040, 0.020, 0.013, 0.016, 12, 10, 5, 4);
    for (const s of [1, -1]) {
      eyesTeeth.addEllipsoid(s * EYE_CENTER_X, EYE_CENTER_Y, EYE_CENTER_Z - 0.008, 0.0145, 0.0135, 0.012, 12, 10, 5, 3);
    }
  } else if (!hasRealSkull) {
    for (const isUpper of [true, false]) {
      const rx = isUpper ? 0.024 : 0.022;
      const rz = isUpper ? 0.032 : 0.030;
      const yBase = isUpper ? -0.062 : (-0.070 - MANDIBLE_PIVOT_Y);
      const bIdx = isUpper ? 3 : 4;
      for (let i = 0; i < 16; i++) {
        const ang = ((i / 15) * 2 - 1) * 1.44;
        eyesTeeth.addEllipsoid(Math.sin(ang) * rx, yBase, 0.040 + Math.cos(ang) * rz, 0.0030, 0.0044, 0.0024, 6, 5, 2, bIdx);
      }
    }
  }
  // Detailed eyeballs nestled cleanly behind the real sculpted open eyelids
  for (const b of [6, 7]) {
    eyesTeeth.addEllipsoid(0, 0, 0, 0.0112, 0.0112, 0.0112, 24, 18, 3, b);
  }

  // ── Joint TMJ eminence guide rails ──
  const jointGeo = new MeshBuilder();
  for (const s of [1, -1]) {
    const rail = [], r = [];
    for (let k = 0; k <= 8; k++) {
      const dz = -0.002 + (k / 8) * 0.012;
      const ey = dz <= 0 ? 0 : -0.35 * dz - 0.002 * Math.sin(Math.PI * dz / 0.014);
      rail.push([s * 0.048, MANDIBLE_PIVOT_Y + ey, dz]);
      r.push(0.0014);
    }
    jointGeo.addTube(rail, r, r, 6, 7, 3);
  }

  return {
    skeleton: skel.build(),
    eyesTeeth: eyesTeeth.build(),
    tmjRails: jointGeo.build(),
  };
}

// ── Anatomical Conformal Muscle Sheet / Fan / Sphincter Builder ─────────────
// Cervical rest pivot in head-space meters (matches anatomy.blood)
const CERVICAL_REST = [0.0, -0.156, -0.023];

// Applies column-major 4x4 bone transform to a head-rest point relative to bone rest pivot
function boneDeltaPoint(m, p, restX, restY, restZ) {
  const lx = p[0] - restX;
  const ly = p[1] - restY;
  const lz = p[2] - restZ;
  return [
    m[0] * lx + m[4] * ly + m[8] * lz + m[12],
    m[1] * lx + m[5] * ly + m[9] * lz + m[13],
    m[2] * lx + m[6] * ly + m[10] * lz + m[14],
  ];
}

function boneDeltaNormal(m, n) {
  return v3Norm(
    m[0] * n[0] + m[4] * n[1] + m[8] * n[2],
    m[1] * n[0] + m[5] * n[1] + m[9] * n[2],
    m[2] * n[0] + m[6] * n[1] + m[10] * n[2],
  );
}

// Helper: appends a smooth curved, flat-backed anatomical muscle ribbon/sheet/fan
// whose vertices are projected onto the skin envelope at `depth` meters inward in
// head-rest space, then transformed by a live bone blend (`boneXform(p, u, v)`).
function pushPatch(v, idx, segsU, segsV, evalFn, act, flags, xformPt = null, xformNrm = null) {
  const base = v.length / MUSCLE_VERT_STRIDE;
  const row = segsV + 1;
  const grid = new Array((segsU + 1) * row);
  const restGrid = new Array((segsU + 1) * row);
  for (let iu = 0; iu <= segsU; iu++) {
    const u = iu / segsU;
    for (let iv = 0; iv <= segsV; iv++) {
      const vv = iv / segsV;
      const rp = evalFn(u, vv);
      restGrid[iu * row + iv] = rp;
      grid[iu * row + iv] = xformPt ? xformPt(rp, u, vv) : rp;
    }
  }
  // Recompute smooth grid normals pointing strictly outward from head center (0, y*0.25, -0.008)
  for (let iu = 0; iu <= segsU; iu++) {
    const u = iu / segsU;
    for (let iv = 0; iv <= segsV; iv++) {
      const vv = iv / segsV;
      const rp = restGrid[iu * row + iv];
      const p = grid[iu * row + iv];
      const pu0 = restGrid[Math.max(0, iu - 1) * row + iv];
      const pu1 = restGrid[Math.min(segsU, iu + 1) * row + iv];
      const pv0 = restGrid[iu * row + Math.max(0, iv - 1)];
      const pv1 = restGrid[iu * row + Math.min(segsV, iv + 1)];
      const du = [pu1[0] - pu0[0], pu1[1] - pu0[1], pu1[2] - pu0[2]];
      const dv = [pv1[0] - pv0[0], pv1[1] - pv0[1], pv1[2] - pv0[2]];
      let n = v3Cross(du, dv);
      // Use full 3D outward vector so crown (+Y) & occiput (-Z) normals orient cleanly!
      const refY = rp[1] > 0.04 ? (rp[1] - 0.015) : (rp[1] * 0.15);
      const refZ = rp[2] + 0.008;
      if (n[0] * rp[0] + n[1] * refY + n[2] * refZ < 0) n = [-n[0], -n[1], -n[2]];
      const nl = Math.hypot(n[0], n[1], n[2]);
      if (nl < 1e-6) n = v3Norm(rp[0], refY, refZ);
      else n = [n[0] / nl, n[1] / nl, n[2] / nl];
      if (xformNrm) n = xformNrm(n, u, vv);
      v.push(p[0], p[1], p[2], n[0], n[1], n[2], u, vv, act, flags);
    }
  }
  for (let iu = 0; iu < segsU; iu++) {
    for (let iv = 0; iv < segsV; iv++) {
      const a = base + iu * row + iv;
      const b = a + 1;
      const c = base + (iu + 1) * row + iv;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
}

// Builds a broad, surface-conforming muscle strap/sheet/fan along quadratic curve p0 -> pm -> p1
function addConformalBand(v, idx, env, p0, pm, p1, w0, wm, w1, depth, bulgeAmt, segsU, segsV, act, flags, isFan = false, xformPt = null, xformNrm = null) {
  pushPatch(v, idx, segsU, segsV, (u, vv) => {
    const omt = 1 - u;
    const cx = omt * omt * p0[0] + 2 * omt * u * pm[0] + u * u * p1[0];
    const cy = omt * omt * p0[1] + 2 * omt * u * pm[1] + u * u * p1[1];
    const cz = omt * omt * p0[2] + 2 * omt * u * pm[2] + u * u * p1[2];

    const tx = 2 * omt * (pm[0] - p0[0]) + 2 * u * (p1[0] - pm[0]);
    const ty = 2 * omt * (pm[1] - p0[1]) + 2 * u * (p1[1] - pm[1]);
    const tz = 2 * omt * (pm[2] - p0[2]) + 2 * u * (p1[2] - pm[2]);
    const tang = v3Norm(tx, ty, tz);

    let out = v3Norm(cx, cy * 0.25, cz);
    let side = v3Cross(tang, out);
    if (Math.hypot(side[0], side[1], side[2]) < 1e-4) side = [1, 0, 0];
    else side = v3Norm(side[0], side[1], side[2]);

    const w = omt * omt * w0 + 2 * omt * u * wm + u * u * w1;
    const sv = (vv - 0.5) * 2;
    const px = cx + side[0] * sv * w * 0.5;
    const py = cy + side[1] * sv * w * 0.5;
    const pz = cz + side[2] * sv * w * 0.5;

    const edgeRound = Math.sqrt(Math.max(0.0, 1 - sv * sv * 0.96));
    const belly = Math.sin(u * Math.PI);
    const localBulge = (bulgeAmt * (isFan ? (0.45 + 0.55 * (1 - u)) : (0.35 + 0.65 * belly))) * edgeRound * (1 + act * 0.28 * belly);

    const targetDepth = Math.max(flags >= 1 && (flags & 1) === 1 ? 0.0078 : 0.0058, depth - localBulge);
    return env.projectAtDepth(px, py, pz, targetDepth);
  }, act, flags, xformPt, xformNrm);
}

// Builds the iconic ivory Galea Aponeurotica (epicranial aponeurosis) cap wrapping
// the upper cranium and meeting Frontalis along the curved M-scallop edge (Refs 3 & 4).
function addGaleaCap(v, idx, env, xformPt, xformNrm) {
  const segsU = 36;
  const segsV = 18;
  pushPatch(v, idx, segsU, segsV, (u, vv) => {
    const theta = (u - 0.5) * Math.PI * 2;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    const frontDip = Math.max(0, ct);
    const mDip = 0.014 * Math.exp(-0.5 * (Math.abs(theta) / 0.22) ** 2)
               - 0.010 * Math.exp(-0.5 * ((Math.abs(theta) - 0.52) / 0.28) ** 2);
    const yEdge = 0.056 - 0.026 * (1 - frontDip) - mDip * frontDip;
    const yTop = 0.095;
    const phi = vv * Math.PI * 0.5;
    const y = yEdge + (yTop - yEdge) * Math.sin(phi);
    const rFrac = Math.cos(phi);
    const px = st * 0.068 * rFrac;
    const pz = ct * 0.088 * rFrac - 0.008;
    return env.projectAtDepth(px, y, pz, 0.0068);
  }, 0.0, 8.0, xformPt, xformNrm);
}

// Builds broad, flat, concentric Orbicularis Oculi apron (orbital + palpebral) hugging the eye contour
function addOrbicularisOculi(v, idx, env, side, isOrbital, act, flags, shiftY, xformPt, xformNrm) {
  const cx = side * EYE_CENTER_X;
  const cy = EYE_CENTER_Y + shiftY * 0.12;
  const ringU = 34;
  const ringV = 6;
  const rInX = isOrbital ? 0.0138 : 0.0094;
  const rInY = isOrbital ? 0.0070 : 0.0040;
  const rOutX = isOrbital ? 0.0285 : 0.0156;
  const rOutY = isOrbital ? 0.0215 : 0.0088;
  pushPatch(v, idx, ringU, ringV, (u, vv) => {
    const ang = u * Math.PI * 2;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const almond = 1.0 - 0.18 * Math.abs(ca) * (1 - vv);
    const rx = rInX + (rOutX - rInX) * vv;
    const ry = (rInY + (rOutY - rInY) * vv) * almond;
    const lift = isOrbital && sa > 0 ? 0.003 * sa * vv : 0;
    const px = cx + ca * rx;
    const py = cy + sa * ry + lift;
    const pz = EYE_CENTER_Z + 0.020;
    const edgeRound = Math.sin(vv * Math.PI);
    const depth = (isOrbital ? 0.0066 : 0.0062) - edgeRound * 0.0008;
    const p = env.projectAtDepth(px, py, pz, Math.max(0.0058, depth));
    // Ensure outer lateral orbital apron never dips behind the bony orbit wall (Ref B!)
    const minFrontZ = EYE_CENTER_Z + 0.004 + (1.0 - Math.min(1.0, Math.abs(px - cx) / 0.030)) * 0.009;
    if (p[2] < minFrontZ) p[2] = minFrontZ;
    // Clamp strictly inside skin envelope so ZERO orbital muscle pokes through Surprise skin!
    const clamped = env.clampInside(p[0], p[1], p[2], 0.0068);
    return clamped;
  }, act, flags + 16.0, xformPt, xformNrm);
}

// Builds a single quadrant of the sculpted, thick continuous Orbicularis Oris pillow
// wrapping seamlessly around upper/lower lips into the oral commissures (matches Ref 4!).
function addOrbicularisOrisQuad(v, idx, env, side, isUpper, isMarginal, act, flags, xformPt, xformNrm) {
  const segsU = 14;
  const segsV = 6;
  const mouthY = isUpper ? -0.0552 : -0.0570;
  const cxMod = side * 0.0295;
  const yStart = isUpper ? (isMarginal ? -0.0490 : -0.0380) : (isMarginal ? -0.0630 : -0.0745);
  const yEnd = isUpper ? (isMarginal ? -0.0558 : -0.0488) : (isMarginal ? -0.0568 : -0.0628);

  pushPatch(v, idx, segsU, segsV, (u, vv) => {
    const x = cxMod * (1 - u);
    const arch = Math.sin(u * Math.PI * 0.5);
    const cupids = isUpper ? (0.0018 * Math.exp(-0.5 * ((u - 0.82) / 0.14) ** 2) - 0.0010 * Math.exp(-0.5 * ((1 - u) / 0.09) ** 2)) : 0;
    const yLo = mouthY + (yStart - mouthY) * (0.26 + 0.74 * arch);
    const yHi = mouthY + (yEnd - mouthY) * (0.22 + 0.78 * arch);
    const y = yLo + (yHi - yLo) * vv + cupids * (1 - vv);
    const pz = 0.095;
    const pillow = Math.sin(vv * Math.PI) * (0.35 + 0.65 * arch) * (1 + act * 0.22);
    const depth = (isMarginal ? 0.0064 : 0.0068) - pillow * 0.0009;
    return env.projectAtDepth(x, y, pz, Math.max(0.0056, depth));
  }, act, flags + 16.0, xformPt, xformNrm);
}

// Builds a ribbon/sheet directly from LIVE ECS world-space endpoints (p0 -> pm -> p1).
// Never projects onto the static un-tilted rest-space `env` and never double-transforms!
function addWorldBand(v, idx, p0, pm, p1, w0, wm, w1, thick, segsU, segsV, act, flags, centerRef) {
  const base = v.length / MUSCLE_VERT_STRIDE;
  const row = segsV + 1;
  const grid = new Array((segsU + 1) * row);
  const nGrid = new Array((segsU + 1) * row);
  for (let iu = 0; iu <= segsU; iu++) {
    const u = iu / segsU;
    const omt = 1 - u;
    const cx = omt * omt * p0[0] + 2 * omt * u * pm[0] + u * u * p1[0];
    const cy = omt * omt * p0[1] + 2 * omt * u * pm[1] + u * u * p1[1];
    const cz = omt * omt * p0[2] + 2 * omt * u * pm[2] + u * u * p1[2];

    const tx = 2 * omt * (pm[0] - p0[0]) + 2 * u * (p1[0] - pm[0]);
    const ty = 2 * omt * (pm[1] - p0[1]) + 2 * u * (p1[1] - pm[1]);
    const tz = 2 * omt * (pm[2] - p0[2]) + 2 * u * (p1[2] - pm[2]);
    const tang = v3Norm(tx, ty, tz);

    let out = v3Norm(cx - centerRef[0], (cy - centerRef[1]) * 0.45, cz - centerRef[2]);
    let side = v3Cross(tang, out);
    if (Math.hypot(side[0], side[1], side[2]) < 1e-4) side = [1, 0, 0];
    else side = v3Norm(side[0], side[1], side[2]);
    out = v3Norm(...v3Cross(side, tang));
    if (out[0] * (cx - centerRef[0]) + out[1] * (cy - centerRef[1]) + out[2] * (cz - centerRef[2]) < 0) {
      out = [-out[0], -out[1], -out[2]];
    }

    const w = omt * omt * w0 + 2 * omt * u * wm + u * u * w1;
    const belly = Math.sin(u * Math.PI);
    for (let iv = 0; iv <= segsV; iv++) {
      const vv = iv / segsV;
      const sv = (vv - 0.5) * 2;
      const edgeRound = Math.sqrt(Math.max(0, 1 - sv * sv * 0.92));
      const bump = thick * edgeRound * (0.4 + 0.6 * belly) * (1 + act * 0.20 * belly);
      grid[iu * row + iv] = [
        cx + side[0] * sv * w * 0.5 + out[0] * bump,
        cy + side[1] * sv * w * 0.5 + out[1] * bump,
        cz + side[2] * sv * w * 0.5 + out[2] * bump,
      ];
      nGrid[iu * row + iv] = out;
    }
  }
  for (let iu = 0; iu <= segsU; iu++) {
    const u = iu / segsU;
    for (let iv = 0; iv <= segsV; iv++) {
      const vv = iv / segsV;
      const p = grid[iu * row + iv];
      const n = nGrid[iu * row + iv];
      v.push(p[0], p[1], p[2], n[0], n[1], n[2], u, vv, act, flags);
    }
  }
  for (let iu = 0; iu < segsU; iu++) {
    for (let iv = 0; iv < segsV; iv++) {
      const a = base + iu * row + iv;
      const b = a + 1;
      const c = base + (iu + 1) * row + iv;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
}

// Clamps neck-to-head muscle rest projections inside the sleek neck/clavicle cylinder
// so Platysma/SCM/Trapezius never flare onto the wide outer bust shoulders.
function makeNeckEnv(env) {
  const clampR = (x, y, z) => {
    if (y >= -0.110) return [x, y, z];
    const maxR = 0.058 + Math.max(0, (-0.120 - y) * 0.35);
    const rad = Math.hypot(x, z);
    if (rad > maxR && rad > 1e-5) {
      const s = maxR / rad;
      return [x * s, y, z * s];
    }
    return [x, y, z];
  };
  return {
    sampleR: env.sampleR,
    clampInside: env.clampInside,
    projectAtDepth(x, y, z, depth) {
      const p = env.projectAtDepth(x, y, z, depth);
      return clampR(p[0], p[1], p[2]);
    },
  };
}

export function buildDynamicMuscles(muscles, bones, showSup, showDeep, hoveredMuscle, selectedMuscle, envelope = null) {
  const env = envelope || buildSkinEnvelope(null, null);
  const neckEnv = makeNeckEnv(env);
  const count = Math.floor(muscles.length / MUSCLE_STRIDE);
  const v = [];
  const idx = [];

  // Live ECS bone transforms so EVERY conformal muscle sheet tracks head turn, jaw drop & neck bend!
  const hasBones = bones && bones.length >= BONE_STRIDE * 5;
  const mCran = hasBones ? buildBoneMatrix(bones, 3) : null;
  const mMand = hasBones ? buildBoneMatrix(bones, 4) : null;
  const mCerv = hasBones ? buildBoneMatrix(bones, 0) : null;
  const cranCenter = mCran ? [mCran[12], mCran[13], mCran[14]] : [0, 0, 0];
  const neckCenter = [0, -0.11, -0.01];

  const cranPt = mCran ? (p) => boneDeltaPoint(mCran, p, 0, 0, 0) : null;
  const cranNm = mCran ? (n) => boneDeltaNormal(mCran, n) : null;
  const mandPt = mMand ? (p) => boneDeltaPoint(mMand, p, 0, MANDIBLE_PIVOT_Y, 0) : null;
  const mandNm = mMand ? (n) => boneDeltaNormal(mMand, n) : null;
  const blendPt = (mA, rA, mB, rB) => (mA && mB) ? (p, u) => {
    const a = boneDeltaPoint(mA, p, rA[0], rA[1], rA[2]);
    const b = boneDeltaPoint(mB, p, rB[0], rB[1], rB[2]);
    return [a[0] * (1 - u) + b[0] * u, a[1] * (1 - u) + b[1] * u, a[2] * (1 - u) + b[2] * u];
  } : null;
  const blendNm = (mA, mB) => (mA && mB) ? (n, u) => {
    const a = boneDeltaNormal(mA, n);
    const b = boneDeltaNormal(mB, n);
    return v3Norm(a[0] * (1 - u) + b[0] * u, a[1] * (1 - u) + b[1] * u, a[2] * (1 - u) + b[2] * u);
  } : null;

  const c2mPt = blendPt(mCran, [0, 0, 0], mMand, [0, MANDIBLE_PIVOT_Y, 0]);
  const c2mNm = blendNm(mCran, mMand);
  const v2mPt = blendPt(mCerv, CERVICAL_REST, mMand, [0, MANDIBLE_PIVOT_Y, 0]);
  const v2mNm = blendNm(mCerv, mMand);
  const v2cPt = blendPt(mCerv, CERVICAL_REST, mCran, [0, 0, 0]);
  const v2cNm = blendNm(mCerv, mCran);
  const daoPt = (mMand && mCran) ? (p, u) => {
    const wm = 1.0 - 0.55 * u;
    const a = boneDeltaPoint(mMand, p, 0, MANDIBLE_PIVOT_Y, 0);
    const b = boneDeltaPoint(mCran, p, 0, 0, 0);
    return [a[0] * wm + b[0] * (1 - wm), a[1] * wm + b[1] * (1 - wm), a[2] * wm + b[2] * (1 - wm)];
  } : null;
  const daoNm = (mMand && mCran) ? (n, u) => {
    const wm = 1.0 - 0.55 * u;
    const a = boneDeltaNormal(mMand, n);
    const b = boneDeltaNormal(mCran, n);
    return v3Norm(a[0] * wm + b[0] * (1 - wm), a[1] * wm + b[1] * (1 - wm), a[2] * wm + b[2] * (1 - wm));
  } : null;

  // Always show the ivory Galea Aponeurotica cap when superficial muscles are enabled
  if (showSup) {
    addGaleaCap(v, idx, env, cranPt, cranNm);
  }

  for (let i = 0; i < count; i++) {
    const o = i * MUSCLE_STRIDE;
    const layer = muscles[o + 16];
    if (layer < 0.5 && !showSup) continue;
    if (layer >= 0.5 && !showDeep) continue;

    const p0 = [muscles[o], muscles[o + 1], muscles[o + 2]];
    const pm = [muscles[o + 3], muscles[o + 4], muscles[o + 5]];
    const p1 = [muscles[o + 6], muscles[o + 7], muscles[o + 8]];
    const act = muscles[o + 11];
    const side = muscles[o + 18] === 1 ? -1 : 1;
    const isSel = (i === selectedMuscle || i === hoveredMuscle) ? 4.0 : 0.0;
    const flags = (layer >= 0.5 ? 1.0 : 0.0) + isSel;
    const baseDepth = layer >= 0.5 ? 0.0090 : 0.0068;

    // ── Upper Face: Broad Frontalis Sheets (0..3) & Occipitalis (4..5) ──
    if (i >= 0 && i <= 3) {
      const isMed = i <= 1;
      const topY = isMed ? 0.066 : 0.060;
      const botY = 0.017;
      const xMed = isMed ? side * 0.013 : side * 0.036;
      const xLat = isMed ? side * 0.015 : side * 0.043;
      const liftY = act * 0.0020;
      addConformalBand(
        v, idx, env,
        [xLat, topY, 0.062],
        [(xMed + xLat) * 0.5, (topY + botY) * 0.5 + liftY * 0.5, 0.088],
        [xMed, botY + liftY, 0.089],
        isMed ? 0.030 : 0.030, isMed ? 0.031 : 0.030, isMed ? 0.028 : 0.025,
        0.0074, 0.0010, 10, 8, act, flags + 16.0, false, cranPt, cranNm,
      );
      continue;
    }
    if (i === 4 || i === 5) {
      addConformalBand(
        v, idx, env,
        [side * 0.028, -0.024, -0.085],
        [side * 0.030, 0.008, -0.092],
        [side * 0.028, 0.040, -0.084],
        0.036, 0.038, 0.036,
        0.0076, 0.0010, 8, 6, act, flags, false, cranPt, cranNm,
      );
      continue;
    }

    // ── Corrugator / Depressor Supercilii / Procerus (6..10) ──
    if (i === 6 || i === 7) {
      addConformalBand(v, idx, env, [side * 0.006, 0.014, 0.092], [side * 0.018, 0.021, 0.090], [side * 0.034, 0.024, 0.084], 0.009, 0.009, 0.006, 0.0082, 0.0010, 6, 4, act, flags, false, cranPt, cranNm);
      continue;
    }
    if (i === 8 || i === 9) {
      addConformalBand(v, idx, env, [side * 0.007, 0.006, 0.092], [side * 0.010, 0.014, 0.092], [side * 0.014, 0.021, 0.090], 0.007, 0.008, 0.007, 0.0080, 0.0009, 5, 4, act, flags, false, cranPt, cranNm);
      continue;
    }
    if (i === 10) {
      addConformalBand(v, idx, env, [0, -0.006, 0.098], [0, 0.009, 0.095], [0, 0.026, 0.092], 0.010, 0.012, 0.016, 0.0070, 0.0009, 6, 5, act, flags + 16.0, false, cranPt, cranNm);
      continue;
    }

    // ── Orbicularis Oculi concentric aprons (11..14) ──
    if (i >= 11 && i <= 14) {
      const isOrb = (i === 11 || i === 12);
      addOrbicularisOculi(v, idx, env, side, isOrb, act, flags, act * 0.0015, cranPt, cranNm);
      continue;
    }
    if (i === 15 || i === 16) continue;

    // ── Nasal sheets (17..24) — slimmed slightly to expose dark piriform cavity! ──
    if (i === 17 || i === 18) {
      addConformalBand(v, idx, env, [side * 0.017, -0.024, 0.091], [side * 0.010, -0.016, 0.100], [0, -0.010, 0.104], 0.008, 0.010, 0.009, 0.0068, 0.0009, 6, 4, act, flags + 16.0, false, cranPt, cranNm);
      continue;
    }
    if (i === 19 || i === 20) {
      addConformalBand(v, idx, env, [side * 0.017, -0.036, 0.091], [side * 0.017, -0.030, 0.095], [side * 0.013, -0.024, 0.098], 0.006, 0.007, 0.006, 0.0066, 0.0008, 5, 4, act, flags + 16.0, false, cranPt, cranNm);
      continue;
    }
    if (i === 21 || i === 22) {
      addConformalBand(v, idx, env, [side * 0.005, -0.046, 0.082], [side * 0.004, -0.041, 0.085], [side * 0.003, -0.036, 0.086], 0.0045, 0.0045, 0.004, 0.0074, 0.0006, 5, 3, act, flags + 16.0, false, cranPt, cranNm);
      continue;
    }
    if (i === 23 || i === 24) {
      addConformalBand(v, idx, env, [side * 0.013, 0.004, 0.090], [side * 0.016, -0.020, 0.093], [side * 0.017, -0.044, 0.090], 0.0075, 0.0085, 0.010, 0.0068, 0.0009, 8, 5, act, flags + 16.0, false, cranPt, cranNm);
      continue;
    }

    // ── Continuous Sculpted Orbicularis Oris pillow (25..32) ──
    if (i >= 25 && i <= 32) {
      const isUpper = (i === 25 || i === 26 || i === 29 || i === 30);
      const isMarg = (i >= 25 && i <= 28);
      addOrbicularisOrisQuad(v, idx, env, side, isUpper, isMarg, act, flags, isUpper ? cranPt : mandPt, isUpper ? cranNm : mandNm);
      continue;
    }

    // ── Midface broad flat ribbons & fans (33..44) ──
    if (i === 33 || i === 34) {
      addConformalBand(v, idx, env, [side * 0.052, -0.015, 0.056], [side * 0.042, -0.040, 0.074], [side * 0.029, -0.062, 0.084], 0.012, 0.012, 0.009, 0.0068, 0.0010, 8, 5, act, flags + 16.0, false, cranPt, cranNm);
      continue;
    }
    if (i === 35 || i === 36) {
      addConformalBand(v, idx, env, [side * 0.039, -0.017, 0.070], [side * 0.030, -0.036, 0.082], [side * 0.020, -0.050, 0.089], 0.010, 0.010, 0.009, 0.0068, 0.0010, 7, 4, act, flags + 16.0, false, cranPt, cranNm);
      continue;
    }
    if (i === 37 || i === 38) {
      addConformalBand(v, idx, env, [side * 0.026, -0.014, 0.082], [side * 0.022, -0.034, 0.087], [side * 0.016, -0.050, 0.090], 0.016, 0.015, 0.014, 0.0070, 0.0009, 7, 5, act, flags + 16.0, false, cranPt, cranNm);
      continue;
    }
    if (i === 39 || i === 40) {
      addConformalBand(v, idx, env, [side * 0.028, -0.032, 0.078], [side * 0.029, -0.048, 0.081], [side * 0.029, -0.061, 0.083], 0.011, 0.010, 0.009, 0.0086, 0.0010, 6, 4, act, flags, false, cranPt, cranNm);
      continue;
    }
    if (i === 41 || i === 42) {
      addConformalBand(v, idx, env, [side * 0.062, -0.052, 0.036], [side * 0.046, -0.058, 0.064], [side * 0.030, -0.062, 0.083], 0.013, 0.010, 0.007, 0.0068, 0.0008, 7, 4, act, flags + 16.0, false, cranPt, cranNm);
      continue;
    }
    if (i === 43 || i === 44) {
      addConformalBand(v, idx, env, [side * 0.052, -0.054, 0.028], [side * 0.044, -0.059, 0.058], [side * 0.030, -0.062, 0.080], 0.028, 0.024, 0.014, 0.0090, 0.0009, 8, 5, act, flags, true, cranPt, cranNm);
      continue;
    }

    // ── Lower Face: DAO (mandible->modiolus), DLI & Mentalis (mandible) ──
    if (i === 45 || i === 46) {
      addConformalBand(v, idx, env, [side * 0.036, -0.095, 0.060], [side * 0.033, -0.079, 0.072], [side * 0.028, -0.062, 0.082], 0.030, 0.022, 0.012, 0.0072, 0.0010, 8, 6, act, flags + 16.0, true, daoPt, daoNm);
      continue;
    }
    if (i === 47 || i === 48) {
      addConformalBand(v, idx, env, [side * 0.022, -0.094, 0.074], [side * 0.017, -0.081, 0.082], [side * 0.012, -0.069, 0.087], 0.024, 0.021, 0.019, 0.0074, 0.0009, 7, 5, act, flags + 16.0, false, mandPt, mandNm);
      continue;
    }
    if (i === 49 || i === 50) {
      addConformalBand(v, idx, env, [side * 0.007, -0.077, 0.085], [side * 0.007, -0.088, 0.087], [side * 0.005, -0.097, 0.084], 0.011, 0.012, 0.009, 0.0074, 0.0012, 6, 5, act, flags + 16.0, false, mandPt, mandNm);
      continue;
    }

    // ── Platysma broad neck sheet (clamped to sleek neck cylinder) ──
    if (i === 51 || i === 52) {
      addConformalBand(
        v, idx, neckEnv,
        [side * 0.036, -0.152, 0.028],
        [side * 0.038, -0.120, 0.038],
        [side * 0.036, -0.088, 0.052],
        0.034, 0.032, 0.028,
        0.0085, 0.0008, 10, 6, act, flags + 16.0, false, v2mPt, v2mNm,
      );
      continue;
    }

    // ── Auricular slips (53..58) — omitted in Écorché (no outer ear pinna) ──
    if (i >= 53 && i <= 58) {
      continue;
    }

    // ── Masseter (cranium -> mandible) ──
    if (i === 59 || i === 60) {
      addConformalBand(v, idx, env, [side * 0.060, -0.018, 0.036], [side * 0.058, -0.048, 0.022], [side * 0.054, -0.082, 0.018], 0.032, 0.036, 0.034, 0.0074, 0.0012, 8, 6, act, flags + 16.0, false, c2mPt, c2mNm);
      continue;
    }
    if (i === 61 || i === 62) {
      addConformalBand(v, idx, env, [side * 0.058, -0.018, 0.022], [side * 0.056, -0.040, 0.016], [side * 0.054, -0.060, 0.016], 0.022, 0.024, 0.020, 0.0092, 0.0010, 6, 5, act, flags, false, c2mPt, c2mNm);
      continue;
    }

    // ── Broad Cohesive Temporalis Fan (seamless overlap behind orbital rim!) ──
    if (i === 63 || i === 64) {
      addConformalBand(v, idx, env, [side * 0.058, 0.044, 0.036], [side * 0.060, 0.016, 0.032], [side * 0.054, -0.012, 0.030], 0.036, 0.028, 0.016, 0.0076, 0.0010, 8, 5, act, flags + 16.0, true, c2mPt, c2mNm);
      continue;
    }
    if (i === 65 || i === 66) {
      addConformalBand(v, idx, env, [side * 0.068, 0.048, 0.002], [side * 0.065, 0.018, 0.012], [side * 0.054, -0.012, 0.022], 0.042, 0.030, 0.016, 0.0076, 0.0010, 8, 5, act, flags + 16.0, true, c2mPt, c2mNm);
      continue;
    }
    if (i === 67 || i === 68) {
      addConformalBand(v, idx, env, [side * 0.066, 0.034, -0.028], [side * 0.063, 0.010, -0.010], [side * 0.054, -0.012, 0.014], 0.034, 0.024, 0.014, 0.0076, 0.0009, 8, 5, act, flags + 16.0, true, c2mPt, c2mNm);
      continue;
    }

    // ── Sternocleidomastoid (cervical -> cranium mastoid, clamped to neck cylinder) ──
    if (i === 83 || i === 84) {
      addConformalBand(
        v, idx, neckEnv,
        [side * 0.016, -0.165, 0.030],
        [side * 0.036, -0.118, 0.014],
        [side * 0.048, -0.054, -0.022],
        0.022, 0.022, 0.020,
        0.0086, 0.0012, 10, 6, act, flags + 16.0, false, v2cPt, v2cNm,
      );
      continue;
    }

    // ── Upper Trapezius (cervical -> cranium occiput, clamped to neck cylinder) ──
    if (i === 87 || i === 88) {
      addConformalBand(
        v, idx, neckEnv,
        [side * 0.048, -0.148, -0.024],
        [side * 0.040, -0.105, -0.036],
        [side * 0.026, -0.054, -0.064],
        0.024, 0.022, 0.018,
        0.0105, 0.0009, 10, 6, act, flags + 16.0, true, v2cPt, v2cNm,
      );
      continue;
    }

    // ── Remaining deep masticatory, supra/infrahyoid & deep cervical muscles ──
    // ECS outputs p0/pm/p1 in live tilted world space -> render directly via addWorldBand!
    const w = Math.max(0.006, muscles[o + 9] * 0.95);
    const isLowerNeck = (i === 81 || i === 82 || i === 85 || i === 86 || (i >= 89 && i <= 92));
    addWorldBand(v, idx, p0, pm, p1, w, w * 1.1, w * 0.85, Math.min(0.0032, w * 0.25), 7, 4, act, flags + 16.0, isLowerNeck ? neckCenter : cranCenter);
  }

  return { verts: new Float32Array(v), indices: new Uint32Array(idx) };
}

// ── Dynamic Joint Pivot Spheres, Force Vector Arrows & Anchor Markers ────────
export function buildOverlays(joints, muscles, anchors, showJoints, showLandmarks) {
  const mb = new MeshBuilder();
  if (showJoints) {
    const jc = Math.floor(joints.length / JOINT_STRIDE);
    for (let i = 0; i < jc; i++) {
      const o = i * JOINT_STRIDE;
      const px = joints[o], py = joints[o + 1], pz = joints[o + 2];
      const kind = joints[o + 10];
      const r = kind === 3 ? 0.0046 : (kind <= 2 ? 0.0048 : 0.0028);
      mb.addEllipsoid(px, py, pz, r, r, r, 8, 6, 6, 0);
    }
    const mc = Math.floor(muscles.length / MUSCLE_STRIDE);
    for (let i = 0; i < mc; i++) {
      const o = i * MUSCLE_STRIDE;
      const fn = muscles[o + 12];
      if (fn < 0.8) continue;
      const p0 = [muscles[o], muscles[o + 1], muscles[o + 2]];
      const p1 = [muscles[o + 6], muscles[o + 7], muscles[o + 8]];
      const d = v3Norm(p0[0] - p1[0], p0[1] - p1[1], p0[2] - p1[2]);
      const len = Math.min(0.048, 0.007 + Math.log(1 + fn) * 0.006);
      const tip = [p1[0] + d[0] * len, p1[1] + d[1] * len, p1[2] + d[2] * len];
      mb.addTube([p1, tip], [0.0012, 0.0004], [0.0012, 0.0004], 5, 8, 0);
    }
  }
  if (showLandmarks) {
    const ac = Math.floor(anchors.length / 12);
    for (let i = 0; i < ac; i++) {
      const o = i * 12;
      const px = anchors[o], py = anchors[o + 1], pz = anchors[o + 2];
      const kind = anchors[o + 10];
      const mat = kind === 0 ? 9 : (kind === 6 ? 10 : 11);
      const r = kind === 0 ? 0.0042 : (kind === 6 ? 0.0028 : 0.0022);
      mb.addEllipsoid(px, py, pz, r, r, r, 8, 6, mat, 0);
    }
  }
  return mb.build();
}

export function buildBoneMatrix(bones, boneIdx) {
  const o = boneIdx * BONE_STRIDE;
  const px = bones[o], py = bones[o + 1], pz = bones[o + 2];
  const x = bones[o + 3], y = bones[o + 4], z = bones[o + 5], w = bones[o + 6];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return new Float32Array([
    1 - (yy + zz), xy + wz, xz - wy, 0,
    xy - wz, 1 - (xx + zz), yz + wx, 0,
    xz + wy, yz - wx, 1 - (xx + yy), 0,
    px, py, pz, 1,
  ]);
}
